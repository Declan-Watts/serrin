import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const geometry = ['house', 'kit', 'rand', 'home', 'baker', 'shaders'].map(name => 'src/scene/' + name + '.ts');
export async function signature() {
  const hash = createHash('sha256');
  for (const file of geometry) hash.update(await readFile(file));
  return hash.digest('hex');
}

export const lighting: Bun.BunPlugin = {
  name: 'sample-lighting',
  setup(builder) {
    builder.onResolve({filter: /^serrin-lighting$/}, () => ({path: 'maps', namespace: 'light'}));
    builder.onLoad({filter: /.*/, namespace:'light'}, async () => {
      const cached = (await readFile('assets/geometry.sha256', 'utf8')).trim() === await signature();
      // The procedural light baker is still available for anyone editing the sample home.
      const plane = async (i: number) => cached ? (await readFile('assets/light' + i + '.gz')).toString('base64') : '';
      return {loader:'js', contents: "export const sky='" + await plane(0) + "', rooms='" + await plane(1) + "';"};
    });
  },
};
