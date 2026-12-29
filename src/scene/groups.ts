export interface Marker { id: string; x: number; y: number }

/** Join the nearest pair until the tap targets fit. Each centre weights every room equally. */
export function groupMarkers(markers: Marker[], distance = 45) {
  const groups = markers.map(({ id, x, y }) => ({ ids: [id], x, y }));
  while (groups.length > 1) {
    let closest = distance * distance, a = -1, b = -1;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const dx = groups[i].x - groups[j].x, dy = groups[i].y - groups[j].y;
        const d = dx * dx + dy * dy;
        if (d < closest) { a = i; b = j; closest = d; }
      }
    }
    if (a < 0) break;
    const kept = groups[a], [other] = groups.splice(b, 1);
    const ratio = other.ids.length / (kept.ids.length + other.ids.length);
    kept.x += (other.x - kept.x) * ratio;
    kept.y += (other.y - kept.y) * ratio;
    kept.ids.push(...other.ids);
  }
  return groups;
}
