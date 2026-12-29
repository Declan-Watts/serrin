export async function cardAssets() {
  const css = (await Promise.all(['src/ui.css', 'src/ui/climate.css', 'src/ui/family.css', 'src/dashboard/home.css', 'src/dashboard/music.css', 'src/dashboard/power.css', 'src/dashboard/equipment.css', 'src/dashboard/full.css', 'src/dashboard/buttons.css'].map(path => Bun.file(path).text()))).join('\n');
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
  return { css, assets };
}
