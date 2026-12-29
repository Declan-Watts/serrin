import { expect, test } from 'bun:test';
import { checkModel } from '../src/bridge/model';

test('the offline film player carries the same captions as the website', async () => {
  const player = await Bun.file('docs/site.js').text();
  const captions = await Bun.file('docs/film/serrin.vtt').text();
  const encoded = player.match(/data:text\/vtt;base64,([A-Za-z0-9+/=]+)/)?.[1];
  expect(Buffer.from(encoded ?? '', 'base64').toString()).toBe(captions);
});

test('demo and offline tool do not open network connections or persist settings', async () => {
  for (const name of ['demo/index', 'guide']) {
    const html = await Bun.file('docs/' + name + '.html').text();
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("form-action 'none'");
    expect(html).not.toMatch(/(?:src|href)=["'](?:https?:)?\/\//i);
  }
  for (const entry of ['main', 'simulator', 'prepare', 'demo-family', 'family', 'ui/family']) {
    const code = await Bun.file('src/' + entry + '.ts').text();
    expect(code).not.toMatch(/localStorage|sessionStorage|indexedDB|new\s+(?:WebSocket|XMLHttpRequest)\b|fetch\(|callService|sendBeacon/);
  }
});

test('setup and card agree about the GLB names that survive import', () => {
  const json = JSON.stringify({
    scenes: [{ nodes: [0, 1, 2, 3] }],
    nodes: [{ name: 'floor', mesh: 0 }, { mesh: 1 }, { name: 'twice' }, { name: 'twice' }],
    meshes: [{ name: 'overridden' }, { name: 'unnamed_node' }],
  });
  const data = new ArrayBuffer(20 + json.length);
  const view = new DataView(data);
  [0x46546c67, 2, data.byteLength, json.length, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  new Uint8Array(data, 20).set(new TextEncoder().encode(json));
  expect([...checkModel(data, [])]).toEqual(['floor', 'unnamed_node']);
  expect(() => checkModel(data, ['overridden'])).toThrow();
});
