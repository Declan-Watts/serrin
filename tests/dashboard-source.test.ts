import { expect, test } from 'bun:test';
import { configuredEntities, parseConfig } from '../src/bridge/config';
import type { Hass, HassEntity } from '../src/bridge/hass';
import { dashboardPanels } from '../src/dashboard/panels';
import { dashboardSource } from '../src/dashboard/source';
import { sampleFamily } from '../src/demo-family';

const sample = Bun.YAML.parse(await Bun.file('docs/dashboard.yaml').text());
// Reading the buttons made in Serrin has its own tests.
const dashboard = { ...parseConfig(sample).dashboard!, customButtons: false };
const controller = () => {
  const abort = new AbortController();
  const calls: unknown[] = [];
  const entity = (state: string, features: number): HassEntity => ({ state, attributes: { supported_features: features } });
  const hass: Hass = {
    states: {
      'camera.example_entry': { state: 'idle', attributes: { access_token: 'secret', entity_picture: '/api/camera_proxy/camera.example_entry?token=secret' } },
      'media_player.example_tv': entity('off', 128),
      'media_player.example_speaker': entity('playing', 4 | 512),
      'media_player.example_other': entity('playing', 4 | 512),
      'vacuum.example_robot': entity('docked', 8192),
      'fan.example_vent': entity('off', 32),
      'sensor.example_washer': entity('on', 0),
    },
    async fetchWithAuth(path, init) {
      calls.push([path, init?.redirect]);
      return new Response('image', { headers: { 'content-type': 'image/jpeg' } });
    },
    async callService(domain, service, data) { calls.push([domain, service, data]); },
    async callWS(message) { calls.push(message); return {}; },
  };
  const source = dashboardSource(dashboard, () => hass, abort.signal, () => {});
  return { source, calls, abort };
};

test('example config gives the nine dashboard sections in order', () => {
  const { source } = controller();
  const dock = dashboardPanels({ config: dashboard, source, assist() {} }, sampleFamily());
  expect(['Home', ...dock.filter(panel => panel.id !== 'devices').map(panel => panel.label)])
    .toEqual(['Home', 'Lights & TVs', 'Music', 'Power', 'Climate', 'Appliances', 'Cameras', 'Vacuum', 'Calendar']);
});

test('snapshots accept the image types cameras report, and nothing else', async () => {
  const read = (type: string) => {
    const hass: Hass = { states: { 'camera.example_entry': { state: 'idle', attributes: {} } },
      async fetchWithAuth() { return new Response('image', { headers: { 'content-type': type } }); } , async callService() {} };
    return dashboardSource(dashboard, () => hass, new AbortController().signal, () => {}).image('camera.example_entry', new AbortController().signal);
  };
  for (const type of ['image/jpeg', 'image/jpg', 'image/png;x=1']) expect((await read(type)).size).toBe(5);
  for (const type of ['text/html', 'image/svg+xml']) await expect(read(type)).rejects.toThrow();
});

test('an iframe cannot turn sensor readings into switches, change targets or guess stations', async () => {
  const { source, calls } = controller();
  const speaker = 'media_player.example_speaker';
  expect(source.state('media_player.example_other')).toBeUndefined();
  for (const request of [
    () => source.call('media_player.example_other', 'volume_set', { volume_level: 0.2 }),
    () => source.call(speaker, 'volume_set', { volume_level: 0.2, entity_id: 'all' }),
    () => source.call(speaker, 'play_media', { media_content_type: 'music', media_content_id: 'https://example.com/' }),
    () => source.call('sensor.example_washer', 'turn_off'),
    () => source.call('media_player.example_tv', 'turn_off'),
    () => source.call('vacuum.example_robot', 'pause'),
    () => source.call(speaker, 'constructor'),
    () => source.statistics(['sensor.example_washer'], new Date(0), new Date(1)),
  ]) await expect(request()).rejects.toThrow();
  expect(calls).toHaveLength(0);
  await source.call(speaker, 'volume_set', { volume_level: 0.3 });
  await source.call('fan.example_vent', 'turn_on');
  expect(calls).toEqual([
    ['media_player', 'volume_set', { entity_id: speaker, volume_level: 0.3 }],
    ['fan', 'turn_on', { entity_id: 'fan.example_vent' }],
  ]);
});

test('camera reads stay on the proxy, omit signed URLs and stop with the session', async () => {
  const { source, calls, abort } = controller();
  const camera = 'camera.example_entry';
  expect(JSON.stringify(source.state(camera))).not.toContain('secret');
  const cancel = new AbortController();
  await source.image(camera, cancel.signal);
  expect(calls).toEqual([['/api/camera_proxy/' + camera, 'error']]);
  abort.abort();
  expect(source.online()).toBeFalse();
  expect(source.state(camera)).toBeUndefined();
  await expect(source.image(camera, cancel.signal)).rejects.toThrow();
  await expect(source.call('fan.example_vent', 'turn_on')).rejects.toThrow();
  expect(calls).toHaveLength(1);
});

test('links are limited to paths on the same Home Assistant instance', () => {
  const rooms = [{ id: 'living', lights: [] }];
  for (const path of ['//outside.invalid', '/api/../', '/%2foutside', '/test#other', 'javascript:void(0)']) {
    expect(() => parseConfig({ rooms, dashboard: { links: { media: path } } })).toThrow();
  }
});

test('the model can observe an extra sensor without adding a service target', async () => {
  const config = parseConfig(sample);
  const key = 'sensor.example_office';
  config.dashboard!.modelReadings = [key];
  expect(configuredEntities(config)).toContain(key);
  const abort = new AbortController();
  let writes = 0;
  const hass: Hass = { states: { [key]: { state: '120', attributes: {} } }, async callService() { writes++; } };
  const source = dashboardSource(config.dashboard!, () => hass, abort.signal, () => {});
  expect(source.state(key)?.state).toBe('120');
  await expect(source.call(key, 'turn_on')).rejects.toThrow();
  expect(writes).toBe(0);
  abort.abort();
  expect(source.state(key)).toBeUndefined();
});
