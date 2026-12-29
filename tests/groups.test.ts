import { expect, test } from 'bun:test';
import { groupMarkers } from '../src/scene/groups';

test('crowded markers stay centred over their rooms and part as the camera zooms', () => {
  const points = [0, 15, 33, 100].map((x, i) => ({ x, y: 8, id: String(i) }));
  expect(groupMarkers(points)).toEqual([{ x: 16, y: 8, ids: ['0', '1', '2'] }, { x: 100, y: 8, ids: ['3'] }]);
  expect(groupMarkers(points.map(p => ({ ...p, x: 4 * p.x })))).toHaveLength(4);
});

test('no tap targets intersect, and every marker remains reachable', () => {
  const points = Array.from({ length: 32 }, (_, i) => ({ id: String(i), x: i * 13, y: i % 3 * 19 }));
  const groups = groupMarkers(points);
  expect(groups.flatMap(g => g.ids).sort()).toEqual(points.map(point => point.id).sort());
  for (const first of groups) for (const second of groups) {
    if (first !== second) expect(Math.hypot(first.x - second.x, first.y - second.y)).toBeGreaterThanOrEqual(45);
  }
});
