import { expect, test } from 'bun:test';
import { sample, simulate } from '../src/simulator';
import { effects, plan, scenes } from '../src/ui/scenes';

test('scenes leave an on/off light alone when only its level would change', () => {
  const state = sample();
  state.rooms = state.rooms.map(room => ({ ...room, light: true, brightness: 100, dimmable: false }));
  state.unavailable = ['tv', 'blinds', 'media'];
  const morning = scenes.find(scene => scene.id === 'morning')!;
  const movie = scenes.find(scene => scene.id === 'movie')!;
  expect(effects(morning, state)).toEqual(['Lighting on']);
  expect(effects(movie, state)).toEqual([]);
  expect(plan(morning, state, false)).toEqual([]);
  expect(plan(movie, state, false)).toEqual([]);
  state.rooms[0]!.light = false;
  expect(plan(morning, state, false)).toHaveLength(1);
});

for (const scene of scenes) {
  test(scene.label + ' settles in one pass and never operates the lock', () => {
    for (const demo of [false, true]) {
      const home = sample();
      const commands = plan(scene, home, demo);
      const after = commands.reduce(simulate, home);
      expect(commands.some(cmd => cmd.type === 'locked')).toBe(false);
      expect(plan(scene, after, demo)).toEqual([]);
      if (scene.id === 'movie') {
        expect(after.blinds).toBe(false);
        expect(after.tv).toBe(true);
        expect(after.rooms.filter(room => room.light).length).toBe(demo ? 1 : 3);
      }
    }
  });
  test(scene.label + ' skips disconnected devices', () => {
    const state = sample();
    state.unavailable = ['tv', 'blinds', 'media', ...state.rooms.map(r => 'light:' + r.id)];
    expect(plan(scene, state, false)).toEqual([]);
  });
}
