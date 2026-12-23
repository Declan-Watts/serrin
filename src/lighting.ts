import { gunzipSync } from 'fflate';
import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, Vector4 } from 'three';
import { sky, rooms } from 'serrin-lighting';

// The bundled geometry never moves. Ship its eight light channels once instead of
// rendering several hundred shadow passes on every phone that opens the dashboard.
function atlas(encoded: string, sunlight: boolean) {
  const packed = atob(encoded);
  const bytes = new Uint8Array(packed.length);
  for (let i = 0; i < packed.length; i++) bytes[i] = packed.charCodeAt(i);
  const planes = gunzipSync(bytes);
  const pixels = 2048 * 2048;
  if (planes.length !== pixels * 4) throw new Error('Invalid light map');
  const data = new Uint16Array(pixels * 4);
  for (let channel = 0; channel < 4; channel++) {
    const table = Uint16Array.from({ length: 256 }, (_, i) =>
      DataUtils.toHalfFloat(sunlight && channel < 3 ? 1.15 * i / 127 : 8 * (i / 255) ** 2));
    for (let i = 0; i < pixels; i++) data[4 * i + channel] = table[planes[channel * pixels + i]];
  }
  const texture = new DataTexture(data, 2048, 2048, RGBAFormat, HalfFloatType);
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return { texture };
}

export const hasLightMaps = Boolean(sky && rooms);

export function cachedLighting() {
  const targets = [atlas(sky, true), atlas(rooms, false)];
  return {
    progress: 1, targets, scaleA: new Vector4(1, 1, 1, 1), scaleB: new Vector4(1, 1, 1, 1),
    step: () => false,
    dispose: () => targets.forEach(target => target.texture.dispose()),
  };
}
