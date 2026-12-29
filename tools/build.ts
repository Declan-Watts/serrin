import { cardAssets } from './assets';
import { exampleModel } from './example';
import { lighting } from './lighting';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const here = resolve(import.meta.dir, '..');
process.chdir(here);
const root = 'docs/demo';
const dist = 'docs/downloads';
await mkdir(dist, { recursive:true });
const { css, assets } = await cardAssets();
const credits = await Bun.file('THIRD_PARTY.md').text();
const banner = '/*! Serrin | Apache-2.0 | Copyright Serrin contributors\n' + credits.replaceAll('*/', '* /') + '\n*/';
for (const [entry, destination] of [
  ['main', root+'/app.js'], ['card',dist+'/serrin-card.js'], ['prepare', 'docs/prepare.js'],
]) {
  const result = await Bun.build({
    entrypoints:['src/'+entry+'.ts'], target:'browser', format:entry==='card'?'esm':'iife',
    banner: entry === 'prepare' ? undefined : banner, minify:true, sourcemap:'none', plugins:entry==='card' ? [lighting, assets] : [lighting],
    define: {'process.env.NODE_ENV':'"production"'},
  });
  if (!result.success || result.outputs.length !== 1) throw new Error(result.logs.join('\n') || 'Unexpected bundle output');
  await Bun.write(destination, result.outputs[0]);
}
await Bun.write(dist+'/third-party.txt',credits);
await Bun.write(root+'/ui.css', css);
await Bun.write('docs/two-rooms.glb', exampleModel());

// Browsers can block a sibling VTT file when the site is opened from disk.
const player = await Bun.file('docs/site.js').text();
const track = Buffer.from(await Bun.file('docs/film/serrin.vtt').arrayBuffer()).toString('base64');
const synced = player.replace(/data:text\/vtt;base64,[A-Za-z0-9+/=]+/, 'data:text/vtt;base64,' + track);
if (synced !== player) await Bun.write('docs/site.js', synced);
