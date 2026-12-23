import { DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, SRGBColorSpace, UnsignedByteType } from 'three';
import { seeded } from './rand';

/** Everything here is drawn in code. No image files, nothing fetched. */
export const Tex = {
  plain: 0, planks: 1, herringbone: 2, grain: 3, weave: 4, boucle: 5, zellige: 6, stack: 7, terrazzo: 8, marble: 9,
  deck: 10, moss: 11, cane: 12, cladding: 13, rugLiving: 14, rugBedroom: 15, rugStudio: 16, art: 17, screen: 18, knit: 19, paver: 20,
} as const;
export const TEXTURE_SIZE = 512;
const N = TEXTURE_SIZE, LAYERS = 21;

/** Metres covered by one repeat of each texture. */
export const TILE: readonly number[] = [2.4, 2.4, 1.6, 1.3, 0.5, 0.55, 0.96, 0.8, 1.3, 1.8, 1.2, 1.8, 0.24, 1.2, 1, 1, 1, 1, 1, 0.5, 2.4];

type Pixel = [number, number, number, number];
type Shade = (x: number, y: number, out: Pixel) => void;

/** Value noise that repeats after `px` by `py` cells. */
function noise(seed: number): (x: number, y: number, px: number, py: number) => number {
  const r = seeded(seed), table = new Float32Array(4096);
  for (let i = 0; i < 4096; i++) table[i] = r();
  const at = (x: number, y: number, px: number, py: number): number =>
    table[((((x % px) + px) % px) * 73 + (((y % py) + py) % py) * 1031) & 4095]!;
  return (x, y, px, py) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = at(xi, yi, px, py), b = at(xi + 1, yi, px, py), c = at(xi, yi + 1, px, py), d = at(xi + 1, yi + 1, px, py);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

const n1 = noise(4), n2 = noise(9);
/** Repeating cloud, u and v in 0..1. */
const cloud = (u: number, v: number, fx: number, fy: number, octaves = 3): number => {
  let sum = 0, amp = 0.5, total = 0;
  for (let i = 0; i < octaves; i++) { sum += n1(u * fx, v * fy, fx, fy) * amp; total += amp; amp *= 0.5; fx *= 2; fy *= 2; }
  return sum / total;
};
const hash = (a: number, b: number): number => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };
const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Long wood figure, running along u. */
function wood(u: number, v: number, id: number): number {
  const wob = cloud(u + id * 0.37, v, 3, 5, 2);
  const rings = 0.5 + 0.5 * Math.sin((v * 26 + wob * 9 + id * 5) * 2.1);
  const fine = n2(u * 14, v * 170, 14, 170), pores = n2(u * 40, v * 256, 40, 256);
  return 0.84 + 0.09 * rings + 0.1 * (fine - 0.5) + 0.07 * (pores - 0.5) + 0.1 * (wob - 0.5);
}

const timber = (out: Pixel, k: number, warmth = 0): void => {
  out[0] = 255 * Math.min(1, k * 1.04 + warmth); out[1] = 255 * Math.min(1, k * 0.985); out[2] = 255 * Math.min(1, k * 0.93 - warmth);
};

const shades: Partial<Record<number, Shade>> = {
  [Tex.plain]: (x, y, o) => {
    const k = 0.965 + 0.05 * (cloud(x / N, y / N, 6, 6, 4) - 0.5) + 0.015 * (hash(x, y) - 0.5);
    o[0] = o[1] = o[2] = 255 * k;
  },
  [Tex.planks]: (x, y, o) => {
    const rows = 14, v = (y / N) * rows, row = Math.floor(v), f = v - row, shift = hash(row, 3);
    const along = (x / N + shift) * 2, id = Math.floor(along) % 2 + row * 2, g = along - Math.floor(along);
    const gap = Math.min(smooth(0, 0.035, Math.min(f, 1 - f)), smooth(0, 0.0035, Math.min(g, 1 - g)));
    timber(o, (wood(x / N, y / N, id) * (0.86 + 0.2 * hash(id, 7))) * (0.55 + 0.45 * gap), 0.02 * (hash(id, 1) - 0.5)); o[3] = 150 + 90 * gap;
  },
  [Tex.herringbone]: (x, y, o) => {
    const cells = 16, L = 4, cx = (x / N) * cells, cy = (y / N) * cells, i = Math.floor(cx), j = Math.floor(cy);
    const k = (((i - j) % (2 * L)) + 2 * L) % (2 * L), flat = k < L;
    const fx = cx - i, fy = cy - j;
    const ai = flat ? ((i - k) % cells + cells) % cells : i, aj = flat ? j : ((j - (2 * L - 1 - k)) % cells + cells) % cells;
    const id = ai * 17 + aj * 3 + (flat ? 0 : 101);
    const along = flat ? k + fx : 2 * L - 1 - k + fy, across = flat ? fy : fx;
    const gap = Math.min(smooth(0, 0.05, Math.min(across, 1 - across)), smooth(0, 0.05, Math.min(along, L - along)));
    const w = flat ? wood(x / N, y / N, id % 13) : wood(y / N, x / N, id % 13);
    timber(o, w * (0.82 + 0.26 * hash(id, 5)) * (0.55 + 0.45 * gap), 0.03 * (hash(id, 2) - 0.5)); o[3] = 140 + 100 * gap;
  },
  [Tex.grain]: (x, y, o) => { timber(o, wood(x / N, y / N, 2) * 1.02); o[3] = 220; },
  [Tex.weave]: (x, y, o) => {
    const a = Math.sin((x / N) * Math.PI * 2 * 44), b = Math.sin((y / N) * Math.PI * 2 * 44);
    const k = 0.9 + 0.055 * a * b + 0.08 * (cloud(x / N, y / N, 60, 12, 2) - 0.5) + 0.08 * (cloud(x / N, y / N, 12, 60, 2) - 0.5);
    o[0] = o[1] = o[2] = 255 * Math.min(1, k); o[3] = 60;
  },
  [Tex.boucle]: (x, y, o) => {
    const c = n1((x / N) * 44, (y / N) * 44, 44, 44), d = n2((x / N) * 80, (y / N) * 80, 80, 80);
    o[0] = o[1] = o[2] = 255 * Math.min(1, 0.8 + 0.2 * smooth(0.2, 0.75, c) + 0.1 * (d - 0.5)); o[3] = 30;
  },
  [Tex.zellige]: (x, y, o) => {
    const c = 8, u = (x / N) * c, v = (y / N) * c, i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j, id = hash(i, j);
    const gap = smooth(0.01, 0.055, Math.min(f, 1 - f, g, 1 - g));
    const k = 0.74 + 0.26 * id + 0.1 * (cloud(x / N, y / N, 20, 20, 2) - 0.5);
    o[0] = 255 * (k * gap + 0.86 * (1 - gap)); o[1] = 255 * (Math.min(1, k * 1.03) * gap + 0.84 * (1 - gap)); o[2] = 255 * (Math.min(1, k * (0.98 + 0.06 * hash(j, i))) * gap + 0.8 * (1 - gap));
    o[3] = 255 * gap;
  },
  [Tex.stack]: (x, y, o) => {
    const u = (x / N) * 14, v = (y / N) * 4, i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j;
    const gap = Math.min(smooth(0.02, 0.09, Math.min(f, 1 - f)), smooth(0.006, 0.026, Math.min(g, 1 - g)));
    const k = 0.86 + 0.14 * hash(i, j + 9) + 0.06 * (cloud(x / N, y / N, 14, 8, 2) - 0.5);
    o[0] = o[1] = o[2] = 255 * Math.min(1, k * gap + 0.7 * (1 - gap)); o[3] = 255 * gap;
  },
  [Tex.marble]: (x, y, o) => {
    const u = x / N, v = y / N, w = cloud(u, v, 4, 4, 4);
    const vein = Math.pow(1 - Math.abs(Math.sin((u * 2 + v + w * 1.6) * Math.PI)), 9), thin = Math.pow(1 - Math.abs(Math.sin((u - v * 2 + w * 2.2) * Math.PI)), 22);
    const k = 0.97 - 0.2 * vein - 0.16 * thin - 0.05 * (w - 0.5);
    o[0] = 255 * k; o[1] = 255 * (k - 0.008); o[2] = 255 * (k - 0.022); o[3] = 255;
  },
  [Tex.deck]: (x, y, o) => {
    const v = (y / N) * 8, j = Math.floor(v), f = v - j, gap = smooth(0.015, 0.08, Math.min(f, 1 - f));
    timber(o, wood(x / N, y / N, j) * (0.88 + 0.16 * hash(j, 4)) * (0.32 + 0.68 * gap)); o[3] = 90;
  },
  [Tex.moss]: (x, y, o) => {
    const k = 0.68 + 0.34 * cloud(x / N, y / N, 34, 34, 3) + 0.24 * (hash(x >> 1, y >> 1) - 0.5) + 0.2 * (cloud(x / N, y / N, 5, 5, 2) - 0.5);
    o[0] = 255 * Math.min(1, k * 1.02); o[1] = 255 * Math.min(1, k * 1.03); o[2] = 255 * Math.min(1, k * 0.88); o[3] = 10;
  },
  [Tex.cane]: (x, y, o) => {
    const u = (x / N) * 8, v = (y / N) * 8, a = Math.abs(Math.sin((u + v) * Math.PI)), b = Math.abs(Math.sin((u - v) * Math.PI)), c = Math.abs(Math.sin(u * Math.PI)), d = Math.abs(Math.sin(v * Math.PI));
    const k = 0.42 + 0.58 * smooth(0.35, 0.75, Math.max(1 - a, 1 - b, 1 - c * 1.2, 1 - d * 1.2));
    timber(o, k); o[3] = 80;
  },
  [Tex.cladding]: (x, y, o) => {
    const v = (y / N) * 12, j = Math.floor(v), f = v - j, gap = smooth(0.03, 0.14, Math.min(f, 1 - f));
    timber(o, wood(x / N, y / N, j) * (0.84 + 0.2 * hash(j, 2)) * (0.3 + 0.7 * gap)); o[3] = 60;
  },
  [Tex.knit]: (x, y, o) => {
    const u = (x / N) * 20, v = (y / N) * 24, f = u - Math.floor(u), c = Math.abs(f - 0.5) * 2, w = Math.sin((v + c * 0.7) * Math.PI * 2);
    o[0] = o[1] = o[2] = 255 * (0.84 + 0.12 * w * (1 - c * 0.4) + 0.04 * (1 - c)); o[3] = 20;
  },
  [Tex.paver]: (x, y, o) => {
    const k = 0.9 + 0.12 * (cloud(x / N, y / N, 16, 16, 4) - 0.5) + 0.07 * (hash(x, y) - 0.5);
    o[0] = 255 * k; o[1] = 255 * k * 0.99; o[2] = 255 * k * 0.965; o[3] = 40;
  },
};

type Draw = (c: CanvasRenderingContext2D) => void;
const dot = (c: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void => { c.fillStyle = fill; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); };

function terrazzo(c: CanvasRenderingContext2D): void {
  c.fillStyle = '#f7f1e6'; c.fillRect(0, 0, N, N);
  const r = seeded(3), chips = ['#d9a066', '#c96f4a', '#8ca08a', '#b9b1a4', '#e5c9a8', '#7d7a80', '#efe0c6', '#f08fa8'];
  for (let i = 0; i < 620; i++) {
    const x = r() * N, y = r() * N, s = 2 + Math.pow(r(), 2.4) * 10, turn = r() * 7, sides = 4 + Math.floor(r() * 3);
    c.fillStyle = chips[Math.floor(r() * chips.length)]!;
    const wobble = Array.from({ length: sides }, () => 0.6 + r() * 0.6);
    for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) {
      if (x + ox < -20 || x + ox > N + 20 || y + oy < -20 || y + oy > N + 20) continue;
      c.beginPath();
      wobble.forEach((k, j) => { const a = turn + (j / sides) * 6.283; c.lineTo(x + ox + Math.cos(a) * s * k, y + oy + Math.sin(a) * s * k); });
      c.fill();
    }
  }
}

/** Big sun and hills in wool, for under the coffee table. */
function rugLiving(c: CanvasRenderingContext2D): void {
  c.fillStyle = '#f1e2cb'; c.fillRect(0, 0, N, N);
  dot(c, 330, 205, 118, '#f3b23f');
  dot(c, 330, 205, 82, '#f6c765');
  c.fillStyle = '#d9694a'; c.beginPath(); c.moveTo(0, 330); c.bezierCurveTo(120, 210, 260, 280, 330, 340); c.bezierCurveTo(400, 400, 470, 330, N, 300); c.lineTo(N, N); c.lineTo(0, N); c.fill();
  c.fillStyle = '#e99aa2'; c.beginPath(); c.moveTo(0, 420); c.bezierCurveTo(160, 330, 300, 420, N, 380); c.lineTo(N, N); c.lineTo(0, N); c.fill();
  c.fillStyle = '#35506b'; c.beginPath(); c.moveTo(0, 478); c.bezierCurveTo(150, 430, 320, 500, N, 450); c.lineTo(N, N); c.lineTo(0, N); c.fill();
  c.strokeStyle = '#fff3df'; c.lineWidth = 5; c.beginPath(); c.moveTo(40, 130); c.bezierCurveTo(100, 60, 150, 170, 215, 90); c.stroke();
  c.strokeStyle = '#e8cfae'; c.lineWidth = 15; c.strokeRect(7, 7, N - 14, N - 14);
}

function rugBedroom(c: CanvasRenderingContext2D): void {
  c.fillStyle = '#efe6d8'; c.fillRect(0, 0, N, N);
  c.lineWidth = 5; c.strokeStyle = '#a56f6c';
  for (let j = -1; j < 5; j++) for (let i = -1; i < 5; i++) {
    const x = i * 128 + 64, y = j * 128 + 64;
    c.beginPath(); c.moveTo(x, y - 64); c.lineTo(x + 64, y); c.lineTo(x, y + 64); c.lineTo(x - 64, y); c.closePath(); c.stroke();
    dot(c, x, y, 8, '#d99a86');
  }
  c.strokeStyle = '#c98f80'; c.lineWidth = 20; c.strokeRect(10, 10, N - 20, N - 20);
}

function rugStudio(c: CanvasRenderingContext2D): void {
  const rings = ['#2f6f73', '#f0dfc2', '#e8b04a', '#f0dfc2', '#d9694a', '#f0dfc2', '#2f6f73', '#8fb3a4', '#f0dfc2', '#e8b04a'];
  c.fillStyle = rings[0]!; c.fillRect(0, 0, N, N);
  rings.forEach((k, i) => dot(c, N / 2, N / 2, (N / 2) * (1 - i / rings.length), k));
  c.strokeStyle = 'rgba(60,40,30,.16)'; c.lineWidth = 1.5;
  for (let r = 4; r < N / 2; r += 6) { c.beginPath(); c.arc(N / 2, N / 2, r, 0, 7); c.stroke(); }
}

/** Nine small pictures in a three by three sheet. */
function art(c: CanvasRenderingContext2D): void {
  const S = N / 3;
  const cell = (i: number, ground: string, draw: (w: number) => void): void => {
    c.save(); c.translate((i % 3) * S, Math.floor(i / 3) * S); c.beginPath(); c.rect(0, 0, S, S); c.clip(); c.fillStyle = ground; c.fillRect(0, 0, S, S); draw(S); c.restore();
  };
  const shape = (fill: string, path: (number | string)[]): void => { c.fillStyle = fill; c.fill(new Path2D(path.join(' '))); };
  cell(0, '#f6e7cf', () => { dot(c, 100, 62, 34, '#e8583f'); shape('#24425c', ['M0 110 C40 80 90 120', 171, 96, 'V171 H0 Z']); shape('#e8a33d', ['M0 138 C60 112 110 150 171 126 V171 H0 Z']); });
  cell(1, '#f5a7b8', () => { shape('#7b2f45', ['M50 171 V90 a35 35 0 0 1 70 0 V171 Z']); shape('#ffe14a', ['M68 171 V96 a17 17 0 0 1 34 0 V171 Z']); });
  cell(2, '#22395a', () => { dot(c, 86, 80, 48, '#f0dfc2'); dot(c, 108, 68, 46, '#22395a'); for (let i = 0; i < 12; i++) dot(c, 14 + hash(i, 1) * 145, 12 + hash(i, 2) * 145, 2, '#f0dfc2'); });
  cell(3, '#efe3cf', () => { c.strokeStyle = '#3f5a4c'; c.lineWidth = 6; c.beginPath(); c.moveTo(86, 160); c.bezierCurveTo(80, 110, 92, 70, 86, 24); c.stroke(); for (let i = 0; i < 6; i++) for (const s of [-1, 1]) { c.save(); c.translate(86, 140 - i * 21); c.rotate(s * 0.9); c.fillStyle = i % 2 ? '#5f7f66' : '#3f5a4c'; c.beginPath(); c.ellipse(0, -24, 9, 26, 0, 0, 7); c.fill(); c.restore(); } });
  cell(4, '#f3d9b0', () => { for (let i = 0; i < 5; i++) { c.fillStyle = ['#c4583a', '#e08a4a', '#efc06a', '#8aa39a', '#2f5d68'][i]!; c.fillRect(20, 20 + i * 27, 131, 22); } });
  cell(5, '#d86a4c', () => { dot(c, 86, 86, 52, '#f6d9a8'); dot(c, 86, 86, 30, '#d86a4c'); dot(c, 86, 86, 12, '#26324f'); });
  cell(6, '#f7efe0', () => { c.strokeStyle = '#2b2b33'; c.lineWidth = 4; c.beginPath(); c.moveTo(40, 130); c.bezierCurveTo(10, 40, 140, 20, 120, 90); c.bezierCurveTo(110, 130, 60, 120, 80, 80); c.bezierCurveTo(95, 50, 150, 80, 140, 140); c.stroke(); dot(c, 58, 52, 15, '#ff5c93'); });
  cell(7, '#8fb0a4', () => { shape('#f3e6d0', ['M30 171 L86 40 L142 171 Z']); shape('#2f5d58', ['M86 40 L142 171 H92 Z']); dot(c, 134, 40, 16, '#ffd25a'); });
  cell(8, '#f8ecd9', () => {
    const r = seeded(12), p = ['#ff5c93', '#f0a23b', '#2f6f73', '#ffe14a', '#c4583a', '#24425c', '#f5a7b8'];
    for (let i = 0; i < 46; i++) { c.save(); c.translate(20 + r() * 130, 20 + r() * 130); c.rotate(r() * 6); c.globalAlpha = 0.88; c.fillStyle = p[i % p.length]!; c.beginPath(); c.ellipse(0, 0, 8 + r() * 24, 4 + r() * 9, 0, 0, 7); c.fill(); c.restore(); }
  });
}

/** What the television shows: dunes under a low moon. */
function screen(c: CanvasRenderingContext2D): void {
  const sky = c.createLinearGradient(0, 0, 0, N); sky.addColorStop(0, '#2b3f8f'); sky.addColorStop(0.45, '#c0608f'); sky.addColorStop(0.62, '#ffb27a');
  c.fillStyle = sky; c.fillRect(0, 0, N, N); c.save(); c.scale(0.56, 1); dot(c, 640, 215, 66, '#fff0c4'); c.restore();
  const hill = (fill: string, y: number, a: number, b: number): void => { c.fillStyle = fill; c.beginPath(); c.moveTo(0, y); c.bezierCurveTo(140, y - a, 280, y + b, N, y - a * 0.4); c.lineTo(N, N); c.lineTo(0, N); c.fill(); };
  hill('#9c5a92', 330, 70, 40); hill('#5b4391', 380, 50, 70); hill('#2f3678', 440, 60, 20); hill('#1d2254', 482, 20, 30);
}

const drawings: Partial<Record<number, Draw>> = {
  [Tex.terrazzo]: terrazzo, [Tex.rugLiving]: rugLiving, [Tex.rugBedroom]: rugBedroom, [Tex.rugStudio]: rugStudio, [Tex.art]: art, [Tex.screen]: screen,
};
const gloss: Partial<Record<number, number>> = { [Tex.terrazzo]: 255, [Tex.art]: 150, [Tex.screen]: 255 };

/** Paints every layer. Call `step` until it returns true, so the page stays responsive. */
export class TextureSheet {
  readonly data = new Uint8Array(N * N * 4 * LAYERS);
  private layer = 0;
  step(): boolean {
    if (this.layer >= LAYERS) return true;
    const layer = this.layer++, base = layer * N * N * 4, draw = drawings[layer], shade = shades[layer];
    if (draw) {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = N;
      const c = canvas.getContext('2d', { willReadFrequently: true });
      if (c) {
        draw(c);
        this.data.set(c.getImageData(0, 0, N, N).data, base);
        const rug = layer === Tex.rugLiving || layer === Tex.rugBedroom || layer === Tex.rugStudio;
        for (let i = 0; i < N * N; i++) {
          const at = base + i * 4;
          if (rug) { const k = 0.9 + 0.1 * hash(i % N, Math.floor(i / N / 3)); for (let j = 0; j < 3; j++) this.data[at + j] = this.data[at + j]! * k; }
          this.data[at + 3] = gloss[layer] ?? 12;
        }
      }
    } else if (shade) {
      const o: Pixel = [255, 255, 255, 255];
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        o[3] = 200; shade(x, y, o);
        const at = base + (y * N + x) * 4;
        for (let j = 0; j < 4; j++) this.data[at + j] = Math.max(0, Math.min(255, o[j]!));
      }
    }
    return this.layer >= LAYERS;
  }

  texture(anisotropy: number): DataArrayTexture {
    const t = new DataArrayTexture(this.data, N, N, LAYERS);
    t.format = RGBAFormat; t.type = UnsignedByteType; t.colorSpace = SRGBColorSpace;
    t.wrapS = t.wrapT = RepeatWrapping; t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter;
    t.generateMipmaps = true; t.anisotropy = anisotropy; t.needsUpdate = true;
    return t;
  }
}
