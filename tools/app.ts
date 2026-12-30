/** Builds this household's own Android app, signed with its own key, and optionally publishes it. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, open, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = resolve(import.meta.dir, '..');
const MIN_SDK = 26;
const PLATFORM = 36;
const HELP = `Build the Serrin Android app for your household.

  bun run app --address https://ha.example.com/lovelace/serrin

  --address <link>  Your dashboard address. Without one, the app asks on first start.
  --name <name>     The app's name on your device. Default: Serrin
  --to <folder>     Also copy the files to Home Assistant's www/serrin/app folder

Your address and name are remembered, so later builds only need: bun run app`;

/** A problem to explain to the person running the command, without a stack trace. */
export class Problem extends Error {}

export type Config = { id: string; name: string; address?: string };
export type Household = { folder: string; config: Config; key: string; password: string; created: boolean };
export type Release = {
  format: 1; id: string; code: number; version: string; file: string; size: number; sha256: string; minSdk: number;
};
/** One finished build, held in memory so nothing can change it between the checks and the copying. */
export type Build = { release: Release; files: [name: string, content: Uint8Array][] };
export type Run = (command: string[], env?: Record<string, string>) => Promise<string>;

// Settings

/** Only a confirmed "no such file" means it isn't there. Anything else, such as a lost permission or share, is an error. */
async function unlessMissing<T>(work: Promise<T>): Promise<T | undefined> {
  try { return await work; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const reason = (error: unknown) => (error as NodeJS.ErrnoException).code ?? (error as Error).message;

// The same rules as Address.java, so a link that is built in is one the app accepts and recognises.
const SPACE = /^[\u0000-\u0020\u00A0\u2000-\u200B\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0000-\u0020\u00A0\u2000-\u200B\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/g;
const LOCAL = /^(localhost|[^.:/]+|.+\.(local|lan|home|internal)|10\..+|192\.168\..+|172\.(1[6-9]|2\d|3[01])\..+)(:\d+)?(\/.*)?$|^[^/]+:8123(\/.*)?$/i;

/** Without a scheme, addresses on a home network get http and the rest https. */
export function checkAddress(text: string): string {
  const refuse = () => new Problem(`"${text}" isn't a valid address. Example: https://ha.example.com/lovelace/serrin`);
  let full = text.replace(SPACE, '');
  if (!full.includes('://')) full = (LOCAL.test(full) ? 'http://' : 'https://') + full;
  const parts = full.match(/^(https?):\/\/(\[[0-9a-f:]+\]|[a-z0-9_-]+(?:\.[a-z0-9_-]+)*)(?::(\d{1,5}))?([/?][^#]*)?(?:#.*)?$/i);
  if (!parts) throw refuse();
  const scheme = parts[1]!.toLowerCase();
  let host = parts[2]!.toLowerCase();
  // Browsers read 010.0.0.1 as 8.0.0.1, and 10.1 as 10.0.0.1. Only the plain spelling is safe.
  if (/(^|\.)(\d+|0x[0-9a-f]*)$/.test(host) && !(/^((0|[1-9]\d{0,2})(\.(?!$)|$)){4}$/.test(host) && host.split('.').every(part => Number(part) < 256))) throw refuse();
  // Bun lets a stray colon at the end through.
  if (host.startsWith('[')) try { host = new URL('http://' + host.replace(/[^:]:]$/, '')).hostname; } catch { throw refuse(); }
  const port = parts[3] === undefined ? undefined : Number(parts[3]);
  if (port !== undefined && (port < 1 || port > 65535)) throw refuse();
  const rest = parts[4] ?? '/';
  if (!/^(?:[\w\-.~!$&()*+,;=:@/?[\]]|%[0-9a-f]{2})*$/i.test(rest) || /\/\.\.?(\/|$)/.test(rest.split('?')[0]!)) throw refuse();
  const usual = scheme === 'https' ? 443 : 80;
  return `${scheme}://${host}${port === undefined || port === usual ? '' : ':' + port}${rest.startsWith('/') ? '' : '/'}${rest}`;
}

export function checkName(text: string): string {
  const name = text.trim();
  if (!name || name.length > 30 || /[\\\p{C}]/u.test(name) || /^[@?]/.test(name))
    throw new Problem('The name must be 1 to 30 characters, with no backslash, and cannot start with @ or ?.');
  return name;
}

const PARTS = ['config.json', 'release.jks', 'password'];
const RESTORE = 'Restore the whole folder from your backup. A new key cannot update apps you already installed.';

/** Reads the household's settings and key, or makes them once. The key is never replaced. */
export async function household(
  folder: string, flags: { address?: string; name?: string }, makeKey: (key: string, password: string) => Promise<void>,
): Promise<Household> {
  const address = flags.address === undefined ? undefined : checkAddress(flags.address);
  const name = flags.name === undefined ? undefined : checkName(flags.name);
  const paths = { config: join(folder, 'config.json'), key: join(folder, 'release.jks'), password: join(folder, 'password') };
  let found: string[] | undefined;
  try { found = await unlessMissing(readdir(folder)); } catch (error) { throw new Problem(`Couldn't open ${folder} (${reason(error)}). Nothing was changed.\n${RESTORE}`); }

  if (!found?.length) {
    let id = 'app.serrin.h';
    while (id.length < 20) {
      const byte = randomBytes(1)[0]!;
      if (byte < 252) id += 'abcdefghijklmnopqrstuvwxyz0123456789'[byte % 36];
    }
    const config: Config = { id, name: name ?? 'Serrin', ...address && { address } };
    await mkdir(resolve(folder, '..'), { recursive: true });
    // Made beside the real folder, then moved there in one step, which can't replace a folder with anything in it.
    const draft = await mkdtemp(folder + '.new-');
    try {
      const password = join(draft, 'password');
      await writeFile(password, randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
      await makeKey(join(draft, 'release.jks'), password);
      await chmod(join(draft, 'release.jks'), 0o600);
      await writeFile(join(draft, 'config.json'), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
      try {
        if (found) await rmdir(folder); // Windows can't move a folder over an empty one.
        await rename(draft, folder);
      } catch (error) {
        if (!await unlessMissing(stat(folder))) throw error;
        throw new Problem(`${folder} was just created, likely by another build. Nothing in it was changed. Run the command again.`);
      }
      return { folder, config, key: paths.key, password: paths.password, created: true };
    } finally {
      await rm(draft, { recursive: true, force: true });
    }
  }

  const missing = PARTS.filter(part => !found.includes(part));
  if (missing.length) throw new Problem(`${folder} is incomplete (missing ${missing.join(' and ')}).\n${RESTORE}`);

  let config: Config;
  try {
    const saved = JSON.parse(await readFile(paths.config, 'utf8')) as Config;
    if (!/^app\.serrin\.h[a-z0-9]{8}$/.test(saved.id)) throw new Error();
    config = { ...saved, name: checkName(saved.name), ...saved.address && { address: checkAddress(saved.address) } };
  } catch (error) {
    throw new Problem(`${paths.config} can't be used. Restore it from your backup.` + (error instanceof Problem ? '\n' + error.message : ''));
  }
  if (address !== undefined || name !== undefined) {
    config = { ...config, ...address && { address }, ...name && { name } };
    await replace(paths.config, JSON.stringify(config, null, 2) + '\n', 0o600);
  }
  return { folder, config, key: paths.key, password: paths.password, created: false };
}

/** Writes beside the file, then swaps it in, so nobody ever reads half of it. */
async function replace(path: string, content: string | Uint8Array, mode = 0o644) {
  const draft = `${path}.${randomUUID()}.new`;
  try {
    const file = await open(draft, 'wx', mode);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally { await file.close(); }
    await rename(draft, path);
  } finally { await rm(draft, { force: true }); }
}

// Release

/** Whole minutes since 2020, so every build is newer than the last without anyone counting. */
export const buildCode = (now: number) => Math.floor((now - Date.UTC(2020, 0, 1)) / 60_000);

export function manifest(config: Config, code: number, version: string, apk: Uint8Array): Release {
  return {
    format: 1, id: config.id, code, version, file: `serrin-${code}.apk`, size: apk.length,
    sha256: createHash('sha256').update(apk).digest('hex'), minSdk: MIN_SDK,
  };
}

/** Refuses a folder that belongs to another household or already has this version. Returns whether it exists. */
export async function checkTarget(folder: string, release: Pick<Release, 'id' | 'code'>): Promise<boolean> {
  const path = join(folder, 'release.json');
  let text: string | undefined;
  try {
    const target = await unlessMissing(stat(folder));
    if (!target) {
      if (!await unlessMissing(stat(resolve(folder, '..')))) throw new Problem(`${folder} doesn't exist. Is the Home Assistant share mounted?`);
      return false;
    }
    if (!target.isDirectory()) throw new Problem(`${folder} isn't a folder.`);
    text = await unlessMissing(readFile(path, 'utf8'));
  } catch (error) {
    throw error instanceof Problem ? error : new Problem(`Couldn't read ${folder} (${reason(error)}), so nothing was copied.`);
  }
  if (text === undefined) return true;
  let published: Partial<Release> | null;
  try { published = JSON.parse(text) as Partial<Release> | null; } catch { throw new Problem(`${path} can't be read, so nothing was copied.`); }
  if (published?.id !== release.id)
    throw new Problem(`${folder} holds a different household's app (${published?.id}). Nothing was copied.`);
  if (!Number.isInteger(published.code) || published.code! >= release.code)
    throw new Problem(`${folder} already has build ${published.code}, and this build is ${release.code}. Nothing was copied. Wait a minute if you just ran a build.`);
  return true;
}

export const releaseFile = (release: Release) => JSON.stringify(release, null, 2) + '\n';

/** The APK goes first and release.json last, so a phone never reads about a file that isn't there yet. */
export async function publish({ release, files }: Build, folder: string, copied: (file: string) => void = () => {}) {
  if (!await checkTarget(folder, release)) await mkdir(folder);
  for (const [name, content] of files) {
    await replace(join(folder, name), content);
    copied(name);
  }
  await checkTarget(folder, release); // Someone else may have published in the meantime.
  await replace(join(folder, 'release.json'), releaseFile(release));
  copied('release.json');
}

/** Fills a fresh folder, then swaps it in, so `folder` is always one whole build. */
export async function save({ release, files }: Build, folder: string) {
  const draft = await mkdtemp(folder + '-new-');
  const old = `${folder}-old-${randomUUID()}`;
  try {
    for (const [name, content] of files) await writeFile(join(draft, name), content);
    await writeFile(join(draft, 'release.json'), releaseFile(release));
    await chmod(draft, 0o755);
    await unlessMissing(rename(folder, old));
    await rename(draft, folder);
  } finally {
    for (const leftover of [draft, old]) await rm(leftover, { recursive: true, force: true });
  }
}

// Tools

const INSTALL = 'Install Android Studio from https://developer.android.com/studio and open it once';

export function sdkFolders(env: NodeJS.ProcessEnv, home: string, platform: string): string[] {
  const usual = platform === 'win32' ? [join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Android', 'Sdk')]
    : platform === 'darwin' ? [join(home, 'Library', 'Android', 'sdk')] : [join(home, 'Android', 'Sdk')];
  return [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, ...usual, join(home, 'Android', 'sdk')].filter((path): path is string => !!path);
}

export async function findSdk(folders: string[]): Promise<{ sdk: string; apksigner: string }> {
  const list = async (...path: string[]) => await unlessMissing(readdir(join(...path))) ?? [];
  let sdk: string | undefined;
  for (const folder of folders) {
    const parts = await list(folder);
    if (!parts.includes('platforms') && !parts.includes('build-tools')) continue;
    sdk = folder;
    break;
  }
  if (!sdk) throw new Problem(`The Android SDK wasn't found. ${INSTALL}, or set ANDROID_HOME.`);
  const versions = (await list(sdk, 'build-tools')).filter(version => new RegExp(`^${PLATFORM}\\.[\\d.]+$`).test(version)).sort();
  const tools = join(sdk, 'build-tools', versions.at(-1) ?? 'none', 'lib');
  if (!(await list(sdk, 'platforms')).includes(`android-${PLATFORM}`) || !(await list(tools)).includes('apksigner.jar'))
    throw new Problem(`The Android SDK in ${sdk} is missing required parts. In Android Studio's SDK Manager, install:\n`
      + `  Android SDK Platform ${PLATFORM}\n  Android SDK Build-Tools ${PLATFORM}.0.0`);
  return { sdk, apksigner: join(tools, 'apksigner.jar') };
}

/** Every place a `java` program may be. */
export function javaPrograms(env: NodeJS.ProcessEnv, home: string, platform: string): string[] {
  const studio = platform === 'win32' ? [join(env.ProgramFiles ?? 'C:\\Program Files', 'Android', 'Android Studio', 'jbr')]
    : platform === 'darwin' ? ['/Applications', join(home, 'Applications')].map(apps => join(apps, 'Android Studio.app/Contents/jbr/Contents/Home'))
    : ['/opt/android-studio', '/usr/local/android-studio', join(home, 'android-studio'), '/snap/android-studio/current/android-studio',
      join(home, '.local/share/JetBrains/Toolbox/apps/android-studio')].map(folder => join(folder, 'jbr'));
  const path = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const homes = [env.JAVA_HOME, ...studio].filter((folder): folder is string => !!folder).map(folder => join(folder, 'bin'));
  return [...homes, ...path].map(folder => join(folder, platform === 'win32' ? 'java.exe' : 'java'));
}

/** The one on the path may be a link or a launcher, so Java itself says where it lives. */
export async function findJava(programs: string[], run: Run, platform: string): Promise<string> {
  for (const java of programs) {
    if (!await isFile(java)) continue;
    const said = await run([java, '-XshowSettings:properties', '-version']).catch(() => '');
    const home = said.match(/java\.home = (.+)/)?.[1]?.trim();
    const version = Number(said.match(/java\.specification\.version = (\d+)/)?.[1]);
    if (home && version >= 17 && await isFile(join(home, 'bin', platform === 'win32' ? 'javac.exe' : 'javac'))) return home;
  }
  throw new Problem(`Java 17 or newer wasn't found. ${INSTALL} (it brings its own), or install a JDK and set JAVA_HOME.`);
}

const isFile = (path: string) => stat(path).then(found => found.isFile(), () => false);

/** Runs a program and returns everything it said. Shows it only when the program fails. */
const run: Run = async (command, env) => {
  const child = Bun.spawn(command, { env: { ...process.env, ...env }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', cwd: ROOT });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code) throw new Error(`${command.find(part => /\.jar$|keytool|java/.test(part)) ?? command[0]} failed (${code}):\n${(out + err).trim()}`);
  return out + err;
};

/** Passwords go by file name, never as an argument another user of the computer could read. */
export const keyCommand = (java: string, key: string, password: string) => [
  join(java, 'bin', 'keytool'), '-genkeypair', '-keystore', key, '-storetype', 'PKCS12', '-storepass:file', password,
  '-alias', 'serrin', '-keyalg', 'RSA', '-keysize', '4096', '-validity', '36500', '-dname', 'CN=Serrin',
];

export const signCommand = (java: string, apksigner: string, home: Household, unsigned: string, signed: string) => [
  join(java, 'bin', 'java'), '-jar', apksigner, 'sign', '--ks', home.key, '--ks-key-alias', 'serrin', '--ks-pass', 'file:' + home.password,
  '--min-sdk-version', String(MIN_SDK), '--v4-signing-enabled', 'false', '--out', signed, unsigned,
];

const escape = (text: string) => text.replace(/[&<>"]/g, sign => `&#${sign.charCodeAt(0)};`);

export async function installPage(name: string): Promise<string> {
  const page = await readFile(join(ROOT, 'android/page/index.html'), 'utf8');
  const font = (await readFile(join(ROOT, 'docs/brand/dm-sans.woff2'))).toString('base64');
  return page.replaceAll('{{name}}', () => escape(name)).replace('{{font}}', () => font);
}

async function build(args: string[]) {
  const { values } = parseArgs({ args, options: {
    address: { type: 'string' }, name: { type: 'string' }, to: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) return console.log(HELP);
  const platform = process.platform;
  const { sdk, apksigner } = await findSdk(sdkFolders(process.env, homedir(), platform));
  const java = await findJava(javaPrograms(process.env, homedir(), platform), run, platform);

  const folder = resolve(process.env.SERRIN_APP_HOME || join(homedir(), '.config', 'serrin-app'));
  const home = await household(folder, values, async (key, password) => { await run(keyCommand(java, key, password)); });
  if (home.created) console.log(`Created your household's signing key in ${folder}

  Back up this folder and keep it private. If you lose it, installed apps can
  never be updated and must be removed and installed again.
`);
  const { config } = home;
  const { version } = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const code = buildCode(Date.now());
  if (values.to) await checkTarget(resolve(values.to), { id: config.id, code });

  console.log(`Building ${config.name} ${version} (${code}). The first build downloads build files and takes a few minutes.`);
  await run([join(java, 'bin', 'java'), '-jar', join(ROOT, 'android/gradle/wrapper/gradle-wrapper.jar'),
    '--project-dir', join(ROOT, 'android'), '--console=plain', '--quiet', ':app:assembleRelease'], {
    JAVA_HOME: java, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk,
    SERRIN_APP_ID: config.id, SERRIN_APP_NAME: encodeURIComponent(config.name), SERRIN_APP_ADDRESS: config.address ?? '',
    SERRIN_APP_CODE: String(code), SERRIN_APP_VERSION: version,
  });

  const out = join(ROOT, 'out');
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(out, 'signing-'));
  let made: Build;
  try {
    const signed = join(work, 'app.apk');
    await run(signCommand(java, apksigner, home, join(ROOT, 'android/app/build/outputs/apk/release/app-release-unsigned.apk'), signed));
    await run([join(java, 'bin', 'java'), '-jar', apksigner, 'verify', '--min-sdk-version', String(MIN_SDK), signed]);
    const apk = await readFile(signed);
    const release = manifest(config, code, version, apk);
    made = { release, files: [
      [release.file, apk],
      ['icon.png', await readFile(join(ROOT, 'docs/brand/mark-512.png'))],
      ['index.html', new TextEncoder().encode(await installPage(config.name))],
    ] };
  } finally { await rm(work, { recursive: true, force: true }); }
  await save(made, join(out, 'app'));
  console.log(`Built out/app/${made.release.file}`);

  if (values.to) {
    await publish(made, resolve(values.to), file => console.log('Copied ' + file));
  } else {
    console.log("Copy everything in out/app to Home Assistant's www/serrin/app folder, release.json last.");
  }
  if (config.address) console.log(`Install page: ${new URL(config.address).origin}/local/serrin/app/index.html`);
}

if (import.meta.main) {
  await build(process.argv.slice(2)).catch((error: Error & { code?: string }) => {
    console.error(error instanceof Problem || error.code?.startsWith('ERR_PARSE_ARGS') ? error.message : error.message + '\n\nThe app was not built.');
    process.exit(1);
  });
}
