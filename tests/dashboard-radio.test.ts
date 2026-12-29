import { expect, test } from 'bun:test';
import { radioStations } from '../src/dashboard/radio';

const url = 'media-source://radio_browser/00000000-0000-4000-8000-000000000001';
const child = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ title: 'Example FM', can_play: true, media_content_id: url, media_content_type: 'audio/mpeg', ...extra });

test('keeps playable stations as a name and a URL', () => {
  expect(radioStations({ children: [child({ title: '  Example\n FM ' })] })).toEqual([{ name: 'Example FM', url }]);
  expect(radioStations({ children: [child(), child({ title: 'Again' })] })).toHaveLength(1);
  expect(radioStations({ children: [child({ title: 'x'.repeat(200) })] })[0]?.name).toHaveLength(80);
});

test('leaves out anything that is not a Radio Browser station', () => {
  for (const extra of [
    { can_play: false }, { can_play: 'true' }, { title: ' ' }, { title: 1 }, { media_content_id: undefined },
    ...[
      'https://radio.example/stream', 'media-source://radio_browser/country/NZ', 'media-source://radio_browser/abc',
      'media-source://camera/00000000-0000-4000-8000-000000000001', `${url}/more`, `${url}?x=1`, `${url}\n`, ` ${url}`,
    ].map((id) => ({ media_content_id: id })),
  ]) expect(radioStations({ children: [child(extra)] })).toEqual([]);
});

test('survives an answer of the wrong shape', () => {
  for (const value of [undefined, null, 'x', [], {}, { children: null }, { children: {} }, { children: [null, 1, 'x', []] }]) {
    expect(radioStations(value)).toEqual([]);
  }
});
