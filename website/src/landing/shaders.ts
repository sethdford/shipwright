// GLSL for the landing page's sea. Everything is drawn in CSS pixels, y down, like the page.

/** The swell. `surface` in sea.ts must match it, because the ship rides on that one. */
const SWELL = `
uniform float uTime, uSwell, uStorm;
uniform vec3 uSurgeA, uSurgeB;
float surge(vec3 s, float x) { float d = (x - s.x) / s.z; return s.y * exp(-d * d); }
float swell(float x, float row) {
  return (sin(x * .011 + uTime * .7 + row * 1.7) * 4. + sin(x * .023 - uTime * .5 + row) * 2.2) * uSwell
    + (sin(x * .0052 - uTime * 1.25 + row * .9) * 20. + sin(x * .013 + uTime * 1.7 + row) * 7.) * uStorm
    - surge(uSurgeA, x) - surge(uSurgeB, x);
}`;

const HEAD = `#version 300 es
precision highp float;
uniform vec2 uView;
uniform float uDpr;
`;

export const SCREEN_VERT = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID % 2, gl_VertexID / 2) * 4. - 1., 0., 1.); }`;

const PIXEL = `
out vec4 color;
vec2 pixel() { return vec2(gl_FragCoord.x, uView.y * uDpr - gl_FragCoord.y) / uDpr; }
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(float x) { float i = floor(x), f = fract(x); return mix(hash(vec2(i, 7.)), hash(vec2(i + 1., 7.)), f * f * (3. - 2. * f)); }
`;

export const SKY_FRAG = `${HEAD}${PIXEL}
uniform float uTime, uHorizon, uStars, uCloud, uFlash;
uniform vec3 uTop, uBottom, uDisc, uCloudColor;
uniform vec3 uSun; // x, y, radius
void main() {
  vec2 p = pixel();
  float down = clamp(p.y / uHorizon, 0., 1.);
  vec3 c = mix(uTop, uBottom, down);

  if (uStars > .01) {
    vec2 cell = floor(p / 46.);
    vec2 at = (cell + .15 + .7 * vec2(hash(cell), hash(cell + 9.))) * 46.;
    float size = .5 + 1.1 * hash(cell + 3.);
    float on = step(.45, hash(cell + 5.)) * (.55 + .45 * sin(uTime * (.6 + hash(cell)) + 40. * hash(cell + 1.)));
    c = mix(c, vec3(.9, .97, .94), (1. - smoothstep(size - .5, size + .5, distance(p, at))) * on * uStars * (1. - down * .8));
  }

  float d = distance(p, uSun.xy);
  c = mix(c, uDisc, exp(-max(d - uSun.z, 0.) / (uSun.z * .55)) * .28);
  c = mix(c, uDisc, 1. - smoothstep(uSun.z - .7, uSun.z + .7, d));

  // Long flat clouds, cut like paper.
  for (int i = 0; i < 4; i++) {
    float k = float(i);
    float x = p.x / (190. + 60. * k) + uTime * (.012 + .006 * k) * (1. + uFlash) + k * 17.3;
    float y = uHorizon * (.2 + .19 * k);
    float n = noise(x) * .65 + noise(x * 2.7) * .25 + noise(x * 6.1) * .1;
    float thick = (n - .5) * 150. * uCloud;
    float body = smoothstep(-.8, .8, thick * .5 - (y - p.y)) * smoothstep(-.8, .8, thick * .28 - (p.y - y));
    c = mix(c, uCloudColor, body * step(0., thick) * .8 * min(1., uCloud));
  }
  c += uFlash * .35 * (1. - down * .4);
  color = vec4(c + (hash(gl_FragCoord.xy) - .5) / 255., 1.);
}`;

export const SEA_FRAG = `${HEAD}${SWELL}${PIXEL}
uniform float uY, uRow, uLines, uGlint, uReach;
uniform vec3 uColor, uDeep, uCrest, uFoam, uSun, uDisc;
uniform vec3 uHull; // x, half length, strength
void main() {
  vec2 p = pixel();
  float depth = p.y - (uY + swell(p.x, uRow));
  float cover = smoothstep(-.6, .6, depth);
  if (cover <= 0.) discard;
  vec3 c = mix(uColor, uDeep, clamp(depth / 420., 0., 1.));

  // Contours follow the swell, wider apart and heavier as they come closer.
  if (uLines > 0.) {
    float gap = 0.;
    for (int i = 0; i < 14; i++) {
      float k = float(i);
      gap += 9. + k * 5.;
      float at = uY + gap + swell(p.x, k + 1.) * (1. + k * .08);
      float pulse = .5 + .5 * sin(p.x * .006 + k * 2.4 - uTime * .35);
      float w = (.35 + k * .13) * (.35 + pulse);
      float line = 1. - smoothstep(w, w + 1., abs(p.y - at));
      float lit = uGlint * exp(-pow((p.x - uSun.x) / (uSun.z * (.5 + k * .07)), 2.)) * (1. - k / 14.);
      c = mix(c, mix(uCrest, uDisc, lit), line * uLines * (1. - smoothstep(uReach * .55, uReach, depth)) * max(1. - k * .06, lit));
    }
  }
  float edge = 1. - smoothstep(1.2, 2.4, depth);
  c = mix(c, uCrest, edge * .55);
  float near = (1. - smoothstep(uHull.y * .8, uHull.y * 1.25, abs(p.x - uHull.x))) * uHull.z;
  float froth = 2. + 3.5 * noise(p.x * .06 - uTime * 2.) + 3. * noise(p.x * .21 + uTime * 3.);
  c = mix(c, uFoam, near * (1. - smoothstep(froth - .8, froth + .8, depth)));
  color = vec4(c, cover);
}`;

const TURN = `
uniform vec2 uView;
uniform vec3 uPlace; // x, y, size
uniform vec3 uCos, uSin; // roll, yaw, pitch
vec3 turn(vec3 p) {
  vec3 a = vec3(p.x, p.y * uCos.x - p.z * uSin.x, p.y * uSin.x + p.z * uCos.x);
  vec3 b = vec3(a.x * uCos.y + a.z * uSin.y, a.y, -a.x * uSin.y + a.z * uCos.y);
  return vec3(b.x, b.y * uCos.z - b.z * uSin.z, b.y * uSin.z + b.z * uCos.z);
}
vec2 project(vec3 p) { float f = 5.2 / (5.2 + p.z) * uPlace.z; return uPlace.xy + vec2(p.x, -p.y) * f; }
vec4 clip(vec2 s, float z) { return vec4(s.x / uView.x * 2. - 1., 1. - s.y / uView.y * 2., z * .28, 1.); }
`;

/** The light looks at the ship from over the viewer's left shoulder. */
const LIGHT = `
const vec3 L = vec3(-.42, .62, -.66);
const vec3 LX = vec3(.8436, 0., -.5369);
const vec3 LY = vec3(.3329, .7846, .5231);
vec3 toLight(vec3 v) { v.y -= .5; return vec3(dot(v, LX), dot(v, LY), -dot(v, L)) * .52; }
`;

const FLUTTER = `
uniform float uTime, uWind;
vec3 blow(vec3 p, vec2 uv, float part) {
  if (part < 99.) p.xz += sin(uTime * 1.3 + part + uv.y * 3.) * .007 * sin(uv.x * 3.14) * uWind;
  if (part > 101.5) p.z += sin(uv.x * 9. - uTime * 6. * uWind) * .035 * uv.x;
  return p;
}`;

export const SHIP_VERT = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aUv;
${TURN}${LIGHT}${FLUTTER}
uniform bool uCasting;
out vec3 vNormal, vLight;
out vec2 vUv;
flat out int vPart;
void main() {
  vec3 v = turn(blow(aPos, aUv.xy, aUv.z));
  vNormal = turn(aNormal);
  vLight = toLight(v);
  vUv = aUv.xy;
  vPart = int(aUv.z + .5);
  gl_Position = uCasting ? vec4(vLight, 1.) : clip(project(v), v.z);
}`;

export const SHIP_FRAG = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
uniform sampler2DShadow uShadow;
uniform vec3 uSail, uSailShade, uSignal, uSignalShade, uHullColor, uHullShade, uFade;
uniform float uSignals[16];
uniform float uShadowOn, uHaze, uFlash;
uniform bool uCasting;
in vec3 vNormal, vLight;
in vec2 vUv;
flat in int vPart;
out vec4 color;
const vec3 L = vec3(-.42, .62, -.66);

/** Shade the way an engraver does: lines that swell as the light goes. */
vec3 engrave(vec3 lit, vec3 shade, float light, float at) {
  float w = fwidth(at);
  float dark = 1. - light;
  float line = smoothstep(dark - w, dark + w, abs(fract(at) - .5) * 2.);
  float ink = mix(1. - line, dark, smoothstep(.25, .6, w));
  return mix(lit, shade, clamp(mix(dark, ink, .55), 0., 1.));
}
float shadow() {
  vec3 s = vLight * .5 + .5;
  float sum = 0.;
  for (int i = 0; i < 4; i++) {
    vec2 o = (vec2(i % 2, i / 2) - .5) * .0022;
    sum += texture(uShadow, vec3(s.xy + o, s.z - .006));
  }
  return mix(1., sum * .25, uShadowOn);
}
void main() {
  if (uCasting) { color = vec4(1.); return; }
  vec3 n = normalize(vNormal);
  if (n.z > 0.) n = -n;
  float light = smoothstep(-.3, .92, dot(n, L));
  vec3 c;
  if (vPart < 16) {
    float on = uSignals[vPart];
    vec3 base = mix(uSail, uSignal, on), shade = mix(uSailShade, uSignalShade, on);
    light *= mix(.38, 1., shadow());
    light *= .82 + .18 * smoothstep(0., .16, vUv.y);
    c = engrave(base, shade, light, vUv.y * 22.);
    float cloth = abs(fract(vUv.x * 6.) - .5) * 2.;
    float w = fwidth(vUv.x * 6.) * 2.;
    c = mix(c, shade, smoothstep(1. - w, 1., cloth) * .4 * step(w, .7));
    float hem = min(min(vUv.x, 1. - vUv.x) * 1.4, 1. - vUv.y);
    c = mix(c, shade, (1. - smoothstep(.0, .025 + fwidth(hem), hem)) * .45);
  } else if (vPart == 100) {
    light *= mix(.5, 1., shadow());
    c = engrave(uHullColor, uHullShade, light, vUv.y * 24.);
    float band = smoothstep(.735, .742, vUv.y) - smoothstep(.862, .869, vUv.y);
    vec3 stripe = mix(uSailShade, uSail, light);
    vec2 port = abs(vec2(fract(vUv.x * 22.) - .5, (vUv.y - .802) * 9.));
    float open = step(max(port.x, port.y), .24) * step(.14, vUv.x) * step(vUv.x, .86);
    c = mix(c, mix(stripe, uHullShade, open), band);
    c = mix(c, uSignal, step(.965, vUv.y));
  } else if (vPart == 101) {
    c = mix(uSignalShade, uSignal, light * .6);
  } else {
    c = uSignal;
  }
  c = mix(c, uFade, uHaze) + uFlash * .25;
  color = vec4(c, 1.);
}`;

export const LINE_VERT = `#version 300 es
layout(location = 0) in vec3 aFrom;
layout(location = 1) in vec3 aTo;
layout(location = 2) in vec3 aShape; // end, side, width
${TURN}
uniform float uMin;
out float vAlpha;
void main() {
  vec3 a = turn(aFrom), b = turn(aTo);
  vec2 s = project(a), e = project(b);
  vec2 along = e - s;
  float len = max(length(along), .001);
  vec2 across = vec2(-along.y, along.x) / len;
  float wide = aShape.z * uPlace.z;
  vAlpha = clamp(wide / uMin, .3, 1.);
  float z = mix(a.z, b.z, aShape.x);
  gl_Position = clip(mix(s, e, aShape.x) + across * aShape.y * max(wide, uMin) * .5, z - .012);
}`;

export const LINE_FRAG = `${HEAD}${SWELL}${PIXEL}
uniform vec3 uInk;
uniform float uBelow, uY; // when uBelow is 1, only the part under the water shows
in float vAlpha;
void main() {
  if (uBelow > .5) {
    vec2 p = pixel();
    if (p.y < uY + swell(p.x, 0.) + 5.) discard;
  }
  color = vec4(uInk, vAlpha);
}`;

export const DOT_VERT = `#version 300 es
layout(location = 0) in vec4 aDot; // x, y, size, alpha
layout(location = 1) in vec4 aTint; // colour, then 1 for a ring
uniform vec2 uView;
uniform float uDpr;
out vec4 vTint;
out float vAlpha;
void main() {
  vTint = aTint;
  vAlpha = aDot.w;
  gl_PointSize = aDot.z * uDpr;
  gl_Position = vec4(aDot.x / uView.x * 2. - 1., 1. - aDot.y / uView.y * 2., 0., 1.);
}`;

export const DOT_FRAG = `#version 300 es
precision highp float;
in vec4 vTint;
in float vAlpha;
out vec4 color;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float w = fwidth(d);
  float body = 1. - smoothstep(1. - 2. * w, 1., d);
  if (vTint.a > .5) body *= smoothstep(.93 - 2. * w, .93, d);
  color = vec4(vTint.rgb, body * vAlpha);
}`;

/** Rain and lightning, over everything. */
export const WEATHER_FRAG = `${HEAD}${PIXEL}
uniform float uTime, uRain, uFlash;
uniform vec3 uBolt; // x, y of the strike, seed
void main() {
  vec2 p = pixel();
  float a = 0.;
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    vec2 q = vec2(p.x + p.y * .28, p.y) / (1. + k * .35);
    float col = floor(q.x / 13.);
    float fall = fract(q.y / 560. - uTime * (1.7 + hash(vec2(col, k)) * .7) + hash(vec2(col, k + 4.)));
    float streak = smoothstep(.93, 1., fall) * (1. - smoothstep(.4, 1.1, abs(fract(q.x / 13.) - .5) * 13.));
    a += streak * step(.45, hash(vec2(col, k + 8.))) * (.34 - k * .07);
  }
  a *= uRain;
  if (uFlash > .01 && p.y < uBolt.y) {
    float seg = p.y / 34. + uBolt.z * 31.;
    float fade = 1. - p.y / uBolt.y;
    float x = uBolt.x + (noise(seg) - .5) * 150. * fade + (noise(seg * 3.1) - .5) * 34. * min(1., fade * 6.);
    float d = abs(p.x - x);
    a = max(a, uFlash * (1. - smoothstep(1.2, 3.2, d)));
    a = max(a, uFlash * .35 * exp(-d / 26.));
  }
  color = vec4(.92, .98, .95, clamp(a, 0., 1.));
}`;
