import { exampleModel } from './example';
import { lighting } from './lighting';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const here = resolve(import.meta.dir, '..');
process.chdir(here);
const root = 'docs/demo';
const dist = 'docs/downloads';
await mkdir(dist, { recursive:true });
const css = (await Promise.all(['src/ui.css', 'src/ui/climate.css', 'src/ui/family.css'].map(path => Bun.file(path).text()))).join('\n');
const url = async (name: string, mime: string) =>
  'data:' + mime + ';base64,' + Buffer.from(await Bun.file('docs/brand/' + name).arrayBuffer()).toString('base64');
const [mark, font] = await Promise.all([url('mark.svg', 'image/svg+xml'), url('dm-sans.woff2', 'font/woff2')]);
const assets: Bun.BunPlugin = {
  name: 'embedded-card-assets',
  setup(build) {
    build.onResolve({filter: /^serrin-assets$/}, () => ({path:'assets',namespace:'serrin'}));
    build.onLoad({filter: /.*/,namespace:'serrin'}, () => ({
      loader:'js',
      contents: Object.entries({css,mark,font}).map(([key,value]) => 'export const '+key+'='+JSON.stringify(value)+';').join('\n'),
    }));
  },
};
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
