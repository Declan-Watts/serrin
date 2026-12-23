import { expect, test } from 'bun:test';
import { sample, simulate } from '../src/simulator';
import { plan, scenes } from '../src/ui/scenes';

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
