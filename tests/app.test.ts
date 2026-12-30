import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Build, buildCode, checkAddress, checkName, checkTarget, findJava, findSdk, household, installPage, javaPrograms, keyCommand, manifest, publish, releaseFile, save,
  sdkFolders, signCommand,
} from '../tools/app';

let base: string;
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), 'serrin-app-')); });
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

const windows = process.platform === 'win32';
const makeKey = async (key: string, password: string) => {
  expect((await readFile(password, 'utf8')).trim()).toMatch(/^[0-9a-f]{64}$/);
  await writeFile(key, 'key');
};
const noKey = async () => { throw new Error('made a second key'); };

test('the first run makes a private folder and later runs reuse it', async () => {
  const folder = join(base, 'a', 'home');
  const first = await household(folder, { address: 'https://HA.example.com:443/lovelace/serrin#x' }, makeKey);
  expect(first.created).toBe(true);
  expect(first.config).toEqual({ id: expect.stringMatching(/^app\.serrin\.h[a-z0-9]{8}$/), name: 'Serrin', address: 'https://ha.example.com/lovelace/serrin' });
  expect((await readdir(folder)).sort()).toEqual(['config.json', 'password', 'release.jks']);
  if (!windows) {
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    for (const file of await readdir(folder)) expect((await stat(join(folder, file))).mode & 0o777).toBe(0o600);
  }
  const password = await readFile(first.password, 'utf8');
  expect(await household(folder, {}, noKey)).toEqual({ ...first, created: false });

  const renamed = await household(folder, { name: "Nan's place" }, noKey);
  expect(renamed.config).toEqual({ ...first.config, name: "Nan's place" });
  expect((await household(folder, {}, noKey)).config).toEqual(renamed.config);
  expect(await readFile(first.password, 'utf8')).toBe(password);
  expect(await readFile(first.key, 'utf8')).toBe('key');
});

test('an address is optional', async () => {
  expect('address' in (await household(join(base, 'home'), {}, makeKey)).config).toBe(false);
});

test('a key is never made while any part of an earlier one is there', async () => {
  for (const lost of ['release.jks', 'password', 'config.json']) {
    const folder = join(base, 'lost-' + lost);
    await household(folder, {}, makeKey);
    await rm(join(folder, lost));
    const left = await readdir(folder);
    await expect(household(folder, { name: 'New' }, noKey)).rejects.toThrow('missing ' + lost);
    expect(await readdir(folder)).toEqual(left);
  }
});

test('an interrupted first run leaves nothing behind and can be repeated', async () => {
  const folder = join(base, 'home');
  await expect(household(folder, {}, async key => { await writeFile(key, 'half'); throw new Error('keytool failed'); })).rejects.toThrow('keytool failed');
  expect(await readdir(base)).toEqual([]);
  await mkdir(folder);
  expect((await household(folder, {}, makeKey)).created).toBe(true);
  expect(await readdir(base)).toEqual(['home']);
});

test('a folder that cannot be searched or read is never treated as new', async () => {
  if (windows || process.getuid?.() === 0) return;
  const folder = join(base, 'home');
  const { key } = await household(folder, {}, makeKey);
  for (const mode of [0o600, 0o000]) {
    await chmod(folder, mode);
    await expect(household(folder, {}, noKey)).rejects.toThrow('Restore');
    expect((await stat(folder)).mode & 0o777).toBe(mode);
  }
  await chmod(folder, 0o700);
  expect(await readFile(key, 'utf8')).toBe('key');
});

test('a folder with anything else in it is refused', async () => {
  await writeFile(join(base, 'notes.txt'), 'mine');
  await expect(household(base, {}, noKey)).rejects.toThrow('incomplete');
  expect(await readdir(base)).toEqual(['notes.txt']);
});

test('of two first runs at once, one wins and the other changes nothing', async () => {
  for (const empty of [false, true]) {
    const folder = join(base, 'home-' + empty);
    if (empty) await mkdir(folder);
    let waiting = 0;
    let go = () => {};
    const both = new Promise<void>(done => { go = done; });
    const slowKey = (name: string) => async (key: string) => { if (++waiting === 2) go(); await both; await writeFile(key, name); };
    const runs = await Promise.allSettled([household(folder, {}, slowKey('one')), household(folder, {}, slowKey('two'))]);
    const won = runs.flatMap((run, i) => run.status === 'fulfilled' ? [{ ...run.value, by: ['one', 'two'][i] }] : []);
    expect(won).toHaveLength(1);
    expect(String((runs.find(run => run.status === 'rejected') as PromiseRejectedResult).reason)).toContain('Run the command again');
    expect(await readFile(won[0]!.key, 'utf8')).toBe(won[0]!.by!);
    expect((await household(folder, {}, noKey)).config).toEqual(won[0]!.config);
    await rm(folder, { recursive: true });
  }
  expect(await readdir(base)).toEqual([]);
});

test('damaged settings and bad values are refused without changing anything', async () => {
  const folder = join(base, 'home');
  const { config } = await household(folder, {}, makeKey);
  await expect(household(folder, { address: 'ftp://ha.example.com' }, noKey)).rejects.toThrow('valid address');
  await expect(household(folder, { name: ' ' }, noKey)).rejects.toThrow('name');
  expect(JSON.parse(await readFile(join(folder, 'config.json'), 'utf8'))).toEqual(config);
  for (const text of ['{', 'null', '{"id":"app.other","name":"Serrin"}']) {
    await writeFile(join(folder, 'config.json'), text);
    await expect(household(folder, {}, noKey)).rejects.toThrow('Restore it');
  }
});

test('the command and the app agree about addresses', async () => {
  const lines = (await readFile('android/app/src/test/resources/addresses.txt', 'utf8')).split('\n').filter(line => line && !line.startsWith('#'));
  expect(lines.length).toBeGreaterThan(50);
  for (const line of lines) {
    const [escaped, stored] = line.split('\t') as [string, string];
    const typed = escaped.replace(/\\u([0-9A-F]{4})/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
    if (stored === '!') { expect(() => checkAddress(typed), typed).toThrow('valid address'); continue; }
    const link = checkAddress(typed);
    expect(link).toBe(stored === '=' ? typed : stored);
    // What a browser would make of it, so the app recognises its own pages.
    expect(new URL(link).href).toBe(link);
  }
});

test('names that could break the build are refused', () => {
  expect(checkName(' Bach & Co "home" ')).toBe('Bach & Co "home"');
  for (const text of ['', 'a\nb', '@string/x', '?attr/x', 'a\\u0041', 'x'.repeat(31)]) expect(() => checkName(text)).toThrow();
});

test('passwords stay out of the arguments', async () => {
  const home = await household(join(base, 'home'), {}, makeKey);
  const password = (await readFile(home.password, 'utf8')).trim();
  const commands = [keyCommand('/java', home.key, home.password), signCommand('/java', '/apksigner.jar', home, 'in.apk', 'out.apk')];
  for (const command of commands) {
    expect(command.join(' ')).toContain(home.password);
    expect(command.join(' ')).not.toContain(password);
  }
});

test('the release file describes the APK', () => {
  const apk = new TextEncoder().encode('apk');
  const code = buildCode(Date.UTC(2026, 11, 28, 0, 0, 59));
  expect(code).toBe(3676320);
  expect(manifest({ id: 'app.serrin.habcd1234', name: 'Serrin' }, code, '0.1.0', apk)).toEqual({
    format: 1, id: 'app.serrin.habcd1234', code, version: '0.1.0', file: 'serrin-3676320.apk', size: 3,
    sha256: createHash('sha256').update('apk').digest('hex'), minSdk: 26,
  });
});

const release = (code: number, id = 'app.serrin.habcd1234') =>
  manifest({ id, name: 'Serrin' }, code, '0.1.0', new TextEncoder().encode('apk ' + code));
const built = (code: number): Build => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  return { release: release(code), files: [[`serrin-${code}.apk`, bytes('apk ' + code)], ['icon.png', bytes('icon')], ['index.html', bytes('page ' + code)]] };
};
const code = (folder: string) => (JSON.parse(readFileSync(join(folder, 'release.json'), 'utf8')) as { code: number }).code;

test('publishing copies the APK first and release.json last, and keeps what was there', async () => {
  await mkdir(join(base, 'serrin'));
  const to = join(base, 'serrin', 'app');
  await publish(built(1), to);
  await writeFile(join(to, 'notes.txt'), 'mine');
  const seen: [string, number][] = [];
  await publish(built(2), to, file => { seen.push([file, code(to)]); });
  expect(seen).toEqual([['serrin-2.apk', 1], ['icon.png', 1], ['index.html', 1], ['release.json', 2]]);
  expect((await readdir(to)).sort()).toEqual(['icon.png', 'index.html', 'notes.txt', 'release.json', 'serrin-1.apk', 'serrin-2.apk']);
});

test('a newer build published during the copy stays in charge', async () => {
  const to = join(base, 'app');
  await publish(built(1), to);
  await expect(publish(built(2), to, file => {
    if (file === 'index.html') writeFileSync(join(to, 'release.json'), releaseFile(release(3)));
  })).rejects.toThrow('already has build 3');
  expect(code(to)).toBe(3);
  expect((await readdir(to)).filter(name => name.endsWith('.new'))).toEqual([]);
});

test('a copy that fails part way leaves the published version in charge', async () => {
  const to = join(base, 'app');
  await publish(built(1), to);
  await mkdir(join(to, 'serrin-2.apk'));
  await expect(publish(built(2), to)).rejects.toThrow();
  expect(code(to)).toBe(1);
  expect((await readdir(to)).filter(name => name.endsWith('.new'))).toEqual([]);
});

test('publishing refuses the wrong household, an old build, and an unmounted or unreadable folder', async () => {
  const to = join(base, 'app');
  await publish(built(5), to);
  const before = await readdir(to);
  await expect(publish(built(4), to)).rejects.toThrow('already has build 5');
  await expect(checkTarget(to, release(5))).rejects.toThrow('already has');
  await expect(checkTarget(to, release(6, 'app.serrin.hother123'))).rejects.toThrow('different household');
  await checkTarget(to, release(6));
  if (!windows && process.getuid?.() !== 0) {
    await chmod(to, 0o600);
    await expect(checkTarget(to, release(6))).rejects.toThrow('nothing was copied');
    await chmod(to, 0o755);
  }
  for (const text of ['{', 'null', '{"id":"app.serrin.habcd1234"}']) {
    await writeFile(join(to, 'release.json'), text);
    await expect(checkTarget(to, release(6))).rejects.toThrow(/copied/);
  }
  expect(await readdir(to)).toEqual(before);
  await expect(checkTarget(join(base, 'missing', 'app'), release(6))).rejects.toThrow('mounted');
});

test('out/app is always one whole build', async () => {
  const folder = join(base, 'app');
  for (const n of [1, 2]) {
    await save(built(n), folder);
    expect((await readdir(folder)).sort()).toEqual(['icon.png', 'index.html', 'release.json', `serrin-${n}.apk`]);
    expect(code(folder)).toBe(n);
  }
  expect(await readdir(base)).toEqual(['app']);
});

test('the SDK is found and missing parts are named', async () => {
  await expect(findSdk([join(base, 'none')])).rejects.toThrow('Android Studio');
  const sdk = join(base, 'sdk');
  await mkdir(join(sdk, 'platforms', 'android-36'), { recursive: true });
  await expect(findSdk([sdk])).rejects.toThrow('Build-Tools 36');
  for (const version of ['35.0.0', '36.0.0', '36.1.0', '36.2.0-rc1']) {
    await mkdir(join(sdk, 'build-tools', version, 'lib'), { recursive: true });
    await writeFile(join(sdk, 'build-tools', version, 'lib', 'apksigner.jar'), '');
  }
  expect(await findSdk([join(base, 'none'), sdk])).toEqual({ sdk, apksigner: join(sdk, 'build-tools', '36.1.0', 'lib', 'apksigner.jar') });
  expect(sdkFolders({ ANDROID_HOME: '/one', ANDROID_SDK_ROOT: '/two' }, '/me', 'darwin').slice(0, 3)).toEqual(['/one', '/two', join('/me', 'Library', 'Android', 'sdk')]);
  expect(sdkFolders({ LOCALAPPDATA: 'L' }, '/me', 'win32')[0]).toBe(join('L', 'Android', 'Sdk'));
});

test('an old Java or one without a compiler is passed over, and a link outside a bin folder is found', async () => {
  const programs: string[] = [];
  for (const [name, javac] of [['old', true], ['jre', false], ['good', true]] as const) {
    const bin = join(base, name, 'bin');
    await mkdir(bin, { recursive: true });
    for (const file of ['java', ...javac ? ['javac'] : []]) await writeFile(join(bin, file), '');
    programs.push(join(bin, 'java'));
  }
  const run = async ([java]: string[]) => {
    const real = realpathSync(java!);
    return `    java.home = ${join(real, '..', '..')}\n    java.specification.version = ${real.includes('old') ? '11' : '21'}\n`;
  };
  expect(await findJava([join(base, 'none', 'java'), ...programs], run, 'linux')).toBe(realpathSync(join(base, 'good')));
  await expect(findJava(programs.slice(0, 2), run, 'linux')).rejects.toThrow('Java 17');
  if (!windows) {
    await mkdir(join(base, 'shims'));
    await symlink(programs[2]!, join(base, 'shims', 'java'));
    expect(await findJava(javaPrograms({ PATH: join(base, 'shims') }, base, 'linux').slice(-1), run, 'linux')).toBe(realpathSync(join(base, 'good')));
  }
  expect(javaPrograms({ JAVA_HOME: '/jdk', PATH: '' }, '/me', 'linux')[0]).toBe(join('/jdk', 'bin', 'java'));
});

test('the install page is self-contained', async () => {
  const page = await installPage('Bach & <Co>');
  expect(page).toContain('Install Bach &#38; &#60;Co&#62;');
  expect(page).not.toContain('{{');
  expect(page).not.toMatch(/(?:src|href)=["']?(?:https?:)?\/\//);
  expect(page).toContain("default-src 'none'");
});
