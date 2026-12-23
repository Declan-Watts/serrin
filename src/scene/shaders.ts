/**
 * Lighting is baked once into two atlases, one channel per light source:
 *   A = sky, sun with blinds open, sun with blinds shut, living room lamps
 *   B = kitchen, bedroom, studio and bathroom lamps
 * The surface shader then mixes them by the current state, so dimming a room is only a uniform.
 */
const cutting = /* glsl */ `
uniform float cutHeight[4];
bool clipped(vec2 cut, float y) {
  if (cut.x < 0.5) return false;
  float h = cutHeight[int(cut.x + 0.5) - 1];
  return cut.y < 0.0 ? y > h : h < cut.y + 0.02;
}
float lowered(vec2 cut, float y) { return cut.x > 0.5 && cut.y >= 0.0 ? min(y, cutHeight[int(cut.x + 0.5) - 1]) : y; }
`;

const tone = /* glsl */ `
vec3 grade(vec3 c) {
  c = max(c, 0.0);
  // Soft shoulder that keeps warm colours warm instead of burning to white.
  float peak = max(c.r, max(c.g, c.b));
  vec3 a = c * (1.0 + c * 0.16) / (1.0 + c * 0.98);
  float p2 = peak * (1.0 + peak * 0.16) / (1.0 + peak * 0.98);
  vec3 b = c * (p2 / max(peak, 1e-4));
  c = mix(a, b, 0.55) * 1.28;
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}`;

export const depthVertex = /* glsl */ `
void main() { gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
export const depthFragment = /* glsl */ `
precision mediump float; out vec4 c; void main() { c = vec4(1.0); }`;

export const bakeVertex = /* glsl */ `
in vec2 aBake; out vec3 vP; out vec3 vN;
void main() { vP = position; vN = normal; gl_Position = vec4(aBake * 2.0 - 1.0, 0.0, 1.0); }`;
export const bakeFragment = /* glsl */ `
precision highp float; precision highp sampler2DShadow;
in vec3 vP; in vec3 vN; out vec4 result;
uniform sampler2DShadow shadow; uniform mat4 views[6]; uniform vec4 source; uniform vec4 mask; uniform float power;
void main() {
  vec3 n = normalize(vN); float light;
  if (source.w < 0.5) {
    float c = dot(n, source.xyz);
    if (c <= 0.0) discard;
    vec4 q = views[0] * vec4(vP + n * 0.016 + source.xyz * 0.012, 1.0);
    light = c * texture(shadow, q.xyz * 0.5 + 0.5);
  } else {
    vec3 d = source.xyz - vP; float r2 = dot(d, d), r = sqrt(r2), c = dot(n, d) / r;
    if (c <= 0.0) discard;
    vec3 p = vP + n * 0.014 + d / r * 0.012, e = p - source.xyz, a = abs(e);
    int f = a.x > a.y && a.x > a.z ? (e.x > 0.0 ? 0 : 1) : a.y > a.z ? (e.y > 0.0 ? 2 : 3) : (e.z > 0.0 ? 4 : 5);
    vec4 q = views[f] * vec4(p, 1.0); vec3 s = q.xyz / q.w * 0.5 + 0.5;
    s.xy = (clamp(s.xy, 0.003, 0.997) + vec2(float(f % 3), float(f / 3))) / vec2(3.0, 2.0);
    light = c / (r2 + 0.06) * texture(shadow, s);
  }
  result = mask * light * power;
}`;

export const houseVertex = /* glsl */ `
in vec3 aColor; in vec4 aMat; in float aRoom; in vec2 aCut; in vec2 aLook; in float aSlide;
out vec3 vP; out vec3 vN; out vec2 vUv; out vec2 vLook; out vec3 vColor; flat out vec4 vMat; flat out float vRoom; flat out vec2 vCut; out float vY;
uniform float slide;
${cutting}
void main() {
  vec3 p = position; p.y += aSlide * slide; vY = p.y;
  p.y = lowered(aCut, p.y);
  vec4 w = modelMatrix * vec4(p, 1.0);
  vP = w.xyz; vN = mat3(modelMatrix) * normal; vUv = uv; vLook = aLook; vColor = aColor; vMat = aMat; vRoom = aRoom; vCut = aCut;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const houseFragment = /* glsl */ `
precision highp float; precision highp sampler2DArray;
in vec3 vP; in vec3 vN; in vec2 vUv; in vec2 vLook; in vec3 vColor; flat in vec4 vMat; flat in float vRoom; flat in vec2 vCut; in float vY;
out vec4 result;
uniform sampler2DArray sheet; uniform sampler2D atlasA; uniform sampler2D atlasB; uniform vec4 scaleA; uniform vec4 scaleB;
uniform float lamps[6]; uniform float focus[6]; uniform vec3 mainLamp[6];
uniform float day; uniform float blinds; uniform float tv; uniform float playing; uniform float robot; uniform vec3 sunDir; uniform vec3 tvPos; uniform vec3 eye;
uniform vec4 probe; uniform vec4 flatA; uniform vec4 flatB;
${cutting}
${tone}
void main() {
  if (clipped(vCut, vY)) discard;
#ifdef GROUND
  vec4 ga = texture(atlasA, vLook) * scaleA, gb = texture(atlasB, vLook) * scaleB;
  float edge = 1.0 - smoothstep(0.55, 1.0, length((vP.xz - vec2(-0.1, 0.1)) / vec2(12.5, 11.0)));
  float shade = clamp(1.0 - ga.r, 0.0, 1.0) * 0.62 * edge;
  vec3 spill = (vec3(1.0, 0.62, 0.32) * (ga.a * lamps[0] + gb.x * lamps[1] + gb.y * lamps[2] + gb.z * lamps[3] + gb.w * lamps[4]) * 0.05) * edge;
  result = vec4(spill, shade); return;
#endif
  vec4 t = texture(sheet, vec3(vUv, vMat.x));
  vec3 base = vColor * t.rgb;
#ifdef MOVING
  vec4 a = probe.w > 0.5 ? texture(atlasA, probe.xy) * scaleA : flatA, b = probe.w > 0.5 ? texture(atlasB, probe.xy) * scaleB : flatB;
  float up = 0.55 + 0.45 * normalize(vN).y; a *= up; b *= up;
#else
  vec4 a = texture(atlasA, vLook) * scaleA, b = texture(atlasB, vLook) * scaleB;
#endif
  int room = int(vRoom + 0.5);
  float sky = a.r, sun = mix(a.b, a.g, blinds), own = lamps[room];
  vec3 n = normalize(vN), v = normalize(eye - vP), r = reflect(-v, n);
  float lamp = a.a * lamps[0] + b.x * lamps[1] + b.y * lamps[2] + b.z * lamps[3] + b.w * lamps[4];

  // Sky, sun and the light that bounces off warm floors.
  vec3 skyDay = mix(vec3(1.02, 0.93, 0.86), vec3(0.80, 0.90, 1.08), 0.5 + 0.5 * n.y) * 0.86;
  vec3 skyNight = mix(vec3(0.085, 0.082, 0.15), vec3(0.075, 0.105, 0.24), 0.5 + 0.5 * n.y) * 1.25;
  vec3 light = mix(skyNight, skyDay, day) * (sky * 0.92 + 0.08);
  light += mix(vec3(0.16, 0.24, 0.52) * 0.55, vec3(1.0, 0.80, 0.56) * 1.75, day) * sun;
  light += vec3(1.0, 0.76, 0.54) * day * 0.24 * (0.4 + 0.6 * sky);
  vec3 warm = vec3(1.0, 0.655, 0.36);
  float level = mix(1.75, 1.0, day);
  light += warm * lamp * level;
  light += vec3(1.0, 0.66, 0.40) * own * (0.07 + 0.17 * sky) * mix(1.0, 0.5, day);

  // Television glow on whatever faces it.
  if (tv > 0.001 && room == 0) {
    vec3 d = tvPos - vP; float d2 = dot(d, d), s = inversesqrt(d2 + 0.001);
    float front = max(-d.z * s, 0.0);
    light += vec3(0.62, 0.52, 1.0) * tv * max(dot(n, d) * s, 0.0) * front / (d2 + 0.45) * (0.25 + 0.75 * sky) * mix(1.1, 0.35, day);
  }

  // A light sheen, kept matte enough to feel illustrated.
  float shine = (1.0 - vMat.y) * (0.35 + 0.65 * t.a), metal = vMat.z, facing = max(dot(n, v), 0.0);
  float fres = 0.04 + 0.96 * pow(1.0 - facing, 5.0);
  float up2 = r.y * 0.5 + 0.5, soft = mix(0.5, up2, shine);
  vec3 around = mix(mix(vec3(0.05, 0.05, 0.10), vec3(0.16, 0.19, 0.36), soft), mix(vec3(0.42, 0.33, 0.27), vec3(1.0, 1.02, 1.08), smoothstep(0.35, 0.95, soft)), day);
  around += warm * own * mix(0.5, 0.25, day) * (0.35 + 0.65 * smoothstep(0.2, 0.9, soft));
  float ao = 0.25 + 0.75 * sky;
  vec3 spec = around * ao;
  float tight = exp2(3.0 + shine * 7.0);
  vec3 h = normalize(v + sunDir);
  float glint = pow(max(dot(n, h), 0.0), tight) * tight * 0.045 * sun;
  spec += glint * mix(vec3(0.12, 0.18, 0.4), vec3(1.7, 1.35, 0.95), day);
  vec3 ld = mainLamp[room] - vP; float l2 = dot(ld, ld); vec3 lh = normalize(v + ld / sqrt(l2));
  spec += warm * own * pow(max(dot(n, lh), 0.0), tight) * tight * 0.05 / (0.6 + l2) * ao;

  vec3 colour = base * light * (1.0 - metal * 0.82);
  colour += mix(vec3(fres * shine * 0.9), base * (0.55 + 0.6 * shine), metal) * spec;

  int kind = int(vMat.w + 0.5);
  if (kind == 1) {
    float lit = own;
    colour = mix(colour, base * vec3(1.0, 0.80, 0.56) * (1.3 + 1.5 * facing) , clamp(lit * 1.15, 0.0, 1.0));
  } else if (kind == 2) {
    colour = mix(vec3(0.012, 0.014, 0.022) + around * (0.03 + fres * 0.5), t.rgb * mix(1.55, 1.25, day) + 0.02, tv);
  } else if (kind == 3) colour = mix(base * 0.15, vec3(2.4, 1.7, 0.3), playing);
  else if (kind == 4) colour = mix(vec3(0.012, 0.014, 0.022) + around * (0.03 + fres * 0.5), t.rgb * 1.25, clamp(own * 1.4, 0.0, 1.0));
  else if (kind == 5) colour = mix(base * 0.2, vec3(1.9, 0.45, 0.9), robot);
#ifdef BLIND
  colour += base * vec3(1.0, 0.78, 0.52) * day * 0.42 * (1.0 - blinds * 0.6);
#endif
  colour *= 1.0 + focus[room] * 0.14;
  colour += base * focus[room] * mix(0.02, 0.035, day);
  result = vec4(grade(colour * mix(1.22, 0.98, day)), 1.0);
}`;

export const glassVertex = /* glsl */ `
in vec2 aCut; in vec3 aTint; out vec3 vP; out vec3 vN; out vec3 vTint; flat out vec2 vCut;
void main() { vP = position; vN = normal; vTint = aTint; vCut = aCut; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
export const glassFragment = /* glsl */ `
precision highp float; in vec3 vP; in vec3 vN; in vec3 vTint; flat in vec2 vCut; out vec4 result;
uniform vec3 eye; uniform float day; uniform float glowing;
${cutting}
void main() {
  if (clipped(vCut, vP.y)) discard;
  vec3 v = normalize(eye - vP); float f = 0.05 + 0.6 * pow(1.0 - abs(dot(normalize(vN), v)), 4.0);
  float band = smoothstep(0.30, 0.34, fract((vTint.y * 0.9 + vTint.z) * 0.5)) - smoothstep(0.50, 0.54, fract((vTint.y * 0.9 + vTint.z) * 0.5));
  float k = f + band * 0.075 + (vTint.x > 0.5 ? 0.05 : 0.0);
  vec3 c = mix(vec3(0.34, 0.44, 0.78), vec3(0.90, 0.97, 1.0), day);
  float body = mix(0.05, 0.16, day);
  result = vec4(c * (k + body * 0.8), (k * 0.55 + body));
}`;

export const haloVertex = /* glsl */ `
in vec2 aCorner; in vec3 aHalo; out vec2 vC; flat out float vRoom;
void main() {
  vC = aCorner; vRoom = aHalo.x;
  vec4 p = viewMatrix * vec4(position, 1.0); p.xy += aCorner * aHalo.y;
  gl_Position = projectionMatrix * p;
}`;
export const haloFragment = /* glsl */ `
precision highp float; in vec2 vC; flat in float vRoom; out vec4 result; uniform float lamps[6]; uniform float day;
void main() {
  float d = length(vC); if (d >= 1.0) discard;
  float g = pow(1.0 - d, 2.6) * 0.34 + pow(1.0 - d, 9.0) * 0.4;
  vec3 c = vec3(1.0, 0.64, 0.32) * g * lamps[int(vRoom + 0.5)] * mix(0.95, 0.34, day);
  result = vec4(c, 0.0);
}`;
