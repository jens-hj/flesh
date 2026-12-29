// Reusable real-time 2D Navier-Stokes viscous blood fluid background for FLESH.
// Swells thick arterial crimson liquid from any viewport click coordinate (x, y),
// curling, mixing, and slowly diffusing into the obsidian (#0B0A0B) canvas.
//
// Public reusable API (mounted on `window.__fleshBlood` by host.js):
//   blood.swell(clientX, clientY, { strength, radius, dirX, dirY })
//   blood.swellNorm(nx, ny, opts)
//   blood.setTheme({ light, noGore })  // light: crimson wash on parchment; noGore: halt and hide
//   blood.destroy()

const BG_RGB = [11 / 255, 10 / 255, 11 / 255] // #0B0A0B

// Initial theme as painted by the <head> bootstrap in index.html
function themeFromDocument() {
  const d = typeof document !== 'undefined' ? document.documentElement.dataset : {}
  return { light: d.theme === 'light', noGore: d.style === 'business' }
}

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`

const SPLAT_VEL_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTarget;
uniform vec2 uPoint;
uniform vec2 uForce;
uniform float uSwirl;
uniform float uExpand;
uniform float uRadius;
uniform float uAspect;
void main() {
  vec2 d = vUv - uPoint;
  d.x *= uAspect;
  float r2 = dot(d, d);
  float falloff = exp(-r2 / max(uRadius, 1e-5));
  // Isotropic screen-pixel radial swelling + tangential swirl curl (converted back to UV velocity)
  float len = sqrt(r2 + 1e-5);
  vec2 radial = d / len;
  vec2 tang = vec2(-radial.y, radial.x);
  vec2 invAspect = vec2(1.0 / max(uAspect, 0.25), 1.0);
  vec2 radialIso = radial * invAspect;
  vec2 tangIso = tang * invAspect;
  vec2 swirlVel = tangIso * uSwirl * smoothstep(0.0, 0.02, len) * falloff;
  vec2 expandVel = radialIso * (uExpand + 0.14 * length(uForce)) * falloff;
  vec2 base = texture(uTarget, vUv).xy;
  outColor = vec4(base + uForce * falloff + swirlVel + expandVel, 0.0, 1.0);
}
`

const SPLAT_DYE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTarget;
uniform vec2 uPoint;
uniform float uAmount;
uniform float uRadius;
uniform float uAspect;
uniform float uSeed;
void main() {
  vec2 d = vUv - uPoint;
  d.x *= uAspect;
  // Slightly organic, lobed liquid droplet edge instead of a sterile circle
  float ang = atan(d.y, d.x);
  float lobe = 1.0 + 0.22 * sin(ang * 3.0 + uSeed) + 0.14 * cos(ang * 5.0 - uSeed * 1.7);
  float r2 = dot(d, d) / (lobe * lobe);
  float splat = exp(-r2 / max(uRadius, 1e-5)) * uAmount;
  vec4 prev = texture(uTarget, vUv);
  // Channel R = dense arterial blood, G = secondary deep venous pigment
  float r = min(2.6, prev.r + splat);
  float g = min(2.2, prev.g + splat * (0.62 + 0.38 * sin(ang * 2.0 + uSeed)));
  outColor = vec4(r, g, 0.0, 1.0);
}
`

// All running marks in one pass each for the velocity and the dye, so that many cost the same as one
const MAX_LEAKS = 24
const LEAK_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTarget;
uniform vec3 uDrops[${MAX_LEAKS}]; // where, and how much
uniform int uCount;
uniform vec2 uValue;
uniform float uRadius;
uniform float uAspect;
void main() {
  float sum = 0.0;
  for (int i = 0; i < uCount; i++) {
    vec2 d = vUv - uDrops[i].xy;
    d.x *= uAspect;
    sum += uDrops[i].z * exp(-dot(d, d) / uRadius);
  }
  outColor = vec4(texture(uTarget, vUv).xy + uValue * sum, 0.0, 1.0);
}
`

// The bleeding parts of usage bars, also all in one pass each: lines, with wounds along them that open and close slowly
const MAX_BARS = 16
const BLEED_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTarget;
uniform vec4 uBars[${MAX_BARS}]; // from, to, height, and how much
uniform int uCount;
uniform vec2 uValue;
uniform float uRadius;
uniform float uAspect;
uniform float uPoint; // the height of a point
uniform float uTime;
float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float noise(float x) {
  float i = floor(x), f = x - i;
  return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f));
}
void main() {
  float sum = 0.0;
  for (int i = 0; i < uCount; i++) {
    vec4 b = uBars[i];
    float x = clamp(vUv.x, b.x, b.y), seed = float(i) * 17.0;
    vec2 d = vec2((vUv.x - x) * uAspect, vUv.y - b.z);
    float at = (x - b.x) * uAspect / uPoint / 24.0;
    float open = 0.5 * (noise(at + seed + uTime * 0.05) + noise(at * 0.6 + seed + 50.0 - uTime * 0.09));
    sum += b.w * (0.25 + 1.5 * smoothstep(0.35, 0.8, open)) * exp(-dot(d, d) / uRadius);
  }
  outColor = vec4(texture(uTarget, vUv).xy + uValue * sum, 0.0, 1.0);
}
`

const AMBIENT_CURL_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uVelocity;
uniform sampler2D uDye;
uniform float uTime;
uniform float uDt;

// Smooth pseudo-noise for slow ambient liquid convection currents
float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float fbm(vec2 p) {
  float v = 0.0;
  v += 0.55 * noise(p);
  v += 0.30 * noise(p * 2.07 + vec2(1.7, -2.3));
  v += 0.15 * noise(p * 4.13 + vec2(-3.1, 4.2));
  return v;
}
void main() {
  vec2 vel = texture(uVelocity, vUv).xy;
  float dye = texture(uDye, vUv).r;
  // Gentle divergence-free curl drift keeps lingering crimson plumes lazily swirling (zero downward gravity)
  float eps = 0.012;
  vec2 p = vUv * 2.5 + vec2(uTime * 0.020, -uTime * 0.016);
  float n1 = fbm(p + vec2(0.0, eps));
  float n2 = fbm(p - vec2(0.0, eps));
  float n3 = fbm(p + vec2(eps, 0.0));
  float n4 = fbm(p - vec2(eps, 0.0));
  vec2 curl = vec2(n1 - n2, -(n3 - n4)) / (2.0 * eps);
  vec2 force = curl * 0.018;
  outColor = vec4(vel + force * uDt, 0.0, 1.0);
}
`

const CURL_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uVelocity;
uniform vec2 uTexel;
void main() {
  float L = texture(uVelocity, vUv - vec2(uTexel.x, 0.0)).y;
  float R = texture(uVelocity, vUv + vec2(uTexel.x, 0.0)).y;
  float T = texture(uVelocity, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture(uVelocity, vUv - vec2(0.0, uTexel.y)).x;
  float vorticity = 0.5 * (R - L - T + B);
  outColor = vec4(vorticity, 0.0, 0.0, 1.0);
}
`

const VORTICITY_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform vec2 uTexel;
uniform float uStrength;
uniform float uDt;
void main() {
  float L = texture(uCurl, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture(uCurl, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture(uCurl, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture(uCurl, vUv - vec2(0.0, uTexel.y)).x;
  float C = texture(uCurl, vUv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(L) - abs(R));
  force /= length(force) + 1e-4;
  force *= uStrength * C;
  vec2 vel = texture(uVelocity, vUv).xy;
  outColor = vec4(vel + force * uDt, 0.0, 1.0);
}
`

const DIVERGENCE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uVelocity;
uniform vec2 uTexel;
void main() {
  float L = texture(uVelocity, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture(uVelocity, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture(uVelocity, vUv + vec2(0.0, uTexel.y)).y;
  float B = texture(uVelocity, vUv - vec2(0.0, uTexel.y)).y;
  vec2 C = texture(uVelocity, vUv).xy;
  if (vUv.x - uTexel.x < 0.0) L = -C.x;
  if (vUv.x + uTexel.x > 1.0) R = -C.x;
  if (vUv.y + uTexel.y > 1.0) T = -C.y;
  if (vUv.y - uTexel.y < 0.0) B = -C.y;
  float div = 0.5 * (R - L + T - B);
  outColor = vec4(div, 0.0, 0.0, 1.0);
}
`

const PRESSURE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uPressure;
uniform sampler2D uDivergence;
uniform vec2 uTexel;
void main() {
  float L = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  float div = texture(uDivergence, vUv).x;
  outColor = vec4((L + R + B + T - div) * 0.25, 0.0, 0.0, 1.0);
}
`

const GRAD_SUB_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uPressure;
uniform sampler2D uVelocity;
uniform vec2 uTexel;
void main() {
  float L = texture(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  vec2 vel = texture(uVelocity, vUv).xy - 0.5 * vec2(R - L, T - B);
  outColor = vec4(vel, 0.0, 1.0);
}
`

const ADVECT_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uDt;
uniform float uDissipation;
uniform float uDiffuse;
void main() {
  vec2 vel = texture(uVelocity, vUv).xy;
  // Velocity is in UV/second so velocity (192x192) and dye (384x384) advect identically
  vec2 coord = clamp(vUv - uDt * vel, vec2(0.001), vec2(0.999));
  vec4 c = texture(uSource, coord);
  if (uDiffuse > 0.0) {
    // Gentle isotropic molecular diffusion so blood edges softly melt into obsidian
    vec4 n = texture(uSource, coord + vec2(0.0, uTexel.y));
    vec4 s = texture(uSource, coord - vec2(0.0, uTexel.y));
    vec4 e = texture(uSource, coord + vec2(uTexel.x, 0.0));
    vec4 w = texture(uSource, coord - vec2(uTexel.x, 0.0));
    c = mix(c, 0.25 * (n + s + e + w), uDiffuse);
  }
  float decay = pow(uDissipation, uDt * 60.0);
  outColor = c * decay;
}
`

const DISPLAY_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uDye;
uniform vec2 uTexel;
uniform float uSpread;
uniform int uLightMode;

// 4x4 Bayer micro-dither removes 8-bit dark-crimson banding completely
float bayer4(vec2 p) {
  int x = int(mod(p.x, 4.0));
  int y = int(mod(p.y, 4.0));
  int idx = y * 4 + x;
  const float m[16] = float[16](
     0.0,  8.0,  2.0, 10.0,
    12.0,  4.0, 14.0,  6.0,
     3.0, 11.0,  1.0,  9.0,
    15.0,  7.0, 13.0,  5.0
  );
  return (m[idx] / 16.0) - 0.5;
}

// Exact sRGB <-> linear <-> Oklab conversions (Björn Ottosson) so crimson-to-obsidian
// blending is perceptually uniform and NEVER dips darker than the #0B0A0B background.
vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, lessThanEqual(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  vec3 cc = clamp(c, 0.0, 1.0);
  vec3 lo = cc * 12.92;
  vec3 hi = 1.055 * pow(cc, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, lessThanEqual(cc, vec3(0.0031308)));
}

vec3 linearToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinear(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

void main() {
  vec2 dye = texture(uDye, vUv).rg;
  // Wide, velvety soft-knee tone curve so dark crimson feathers across a long, lush gradient into obsidian
  float sp = clamp(uSpread, 0.5, 2.0);
  float d = 1.0 - exp(-dye.r * (0.95 + 0.35 * sp));
  float v = 1.0 - exp(-dye.g * 1.05);
  // Broad gamma lift on the outer halo widens the fade tail smoothly without making the core neon
  float halo = pow(clamp(d, 0.0, 1.0), mix(1.05, 0.62, clamp((sp - 0.5) / 1.5, 0.0, 1.0)));

  // Subtle fluid surface gradient sheen on dense curling ridges
  float dL = texture(uDye, vUv - vec2(uTexel.x, 0.0)).r;
  float dR = texture(uDye, vUv + vec2(uTexel.x, 0.0)).r;
  float dB = texture(uDye, vUv - vec2(0.0, uTexel.y)).r;
  float dT = texture(uDye, vUv + vec2(0.0, uTexel.y)).r;
  float ridge = clamp(length(vec2(dR - dL, dT - dB)) * 1.25, 0.0, 1.0) * smoothstep(0.08, 0.6, d);

  // Strictly monotonic Oklab lightness (L >= obsidian.L) & in-gamut crimson stops:
  // guarantees the outer bleed fades smoothly into #0B0A0B with zero dark-trench rim.
  vec3 baseLab     = linearToOklab(srgbToLinear(vec3(${BG_RGB[0].toFixed(5)}, ${BG_RGB[1].toFixed(5)}, ${BG_RGB[2].toFixed(5)})));
  vec3 auraLab     = vec3(baseLab.x + 0.014, 0.028, 0.006); // velvety warm crimson outer mist
  vec3 venousLab   = vec3(baseLab.x + 0.046, 0.058, 0.016); // deep clotted oxblood wisps
  vec3 arterialLab = vec3(baseLab.x + 0.098, 0.086, 0.029); // rich swirling dark venous blood
  vec3 freshLab    = vec3(baseLab.x + 0.168, 0.114, 0.043); // velvety arterial upwelling core
  vec3 ridgeLab    = vec3(0.024, 0.014, 0.005);             // subtle wet curl highlight

  // Flesh Light: pigment on parchment (#F5F0E8). Lightness strictly DEcreases through
  // dilute crimson (#D47A82) and arterial (#AE1D33) to a clotted core (#780F20), so it reads
  // as wet blood soaking into the paper. Same stops as blood_ramp(true) in pkg/ui/fluid.blood.
  if (uLightMode == 1) {
    baseLab     = vec3(0.9568, 0.0021, 0.0117);
    auraLab     = vec3(0.8868, 0.0295, 0.0109);
    venousLab   = vec3(0.6797, 0.1085, 0.0287);
    arterialLab = vec3(0.4882, 0.1673, 0.0604);
    freshLab    = vec3(0.3712, 0.1288, 0.0461);
    ridgeLab    = vec3(-0.042, 0.022, 0.008);
  }

  vec3 lab = baseLab;
  lab = mix(lab, auraLab,     smoothstep(0.002, 0.22, halo));
  lab = mix(lab, venousLab,   smoothstep(0.050, 0.46, halo));
  lab = mix(lab, arterialLab, smoothstep(0.22,  0.76, d * 0.85 + v * 0.25));
  lab = mix(lab, freshLab,    smoothstep(0.58,  0.98, d) * 0.66);
  lab += ridgeLab * ridge * 0.42;

  vec3 col = linearToSrgb(oklabToLinear(lab));

  // Anti-banding micro-dither
  col += (bayer4(gl_FragCoord.xy) / 255.0) * 1.35;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`

function compileShader(gl, type, src) {
  const s = gl.createShader(type)
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s)
    gl.deleteShader(s)
    throw new Error(`Blood fluid shader compile failed: ${info}`)
  }
  return s
}

function linkProgram(gl, vs, fragSrc) {
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc)
  const p = gl.createProgram()
  gl.attachShader(p, vs)
  gl.attachShader(p, fs)
  gl.linkProgram(p)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(p)
    gl.deleteProgram(p)
    throw new Error(`Blood fluid program link failed: ${info}`)
  }
  const uniforms = {}
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS)
  for (let i = 0; i < n; i++) {
    const u = gl.getActiveUniform(p, i)
    if (u) uniforms[u.name] = gl.getUniformLocation(p, u.name)
  }
  return { program: p, uniforms }
}

function createFbo(gl, w, h, internalFormat, format, type, filter) {
  const tex = gl.createTexture()
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null)

  const fbo = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
  gl.viewport(0, 0, w, h)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(fbo)
    gl.deleteTexture(tex)
    return null
  }
  return { tex, fbo, w, h }
}

function createDoubleFbo(gl, w, h, internalFormat, format, type, filter) {
  const a = createFbo(gl, w, h, internalFormat, format, type, filter)
  const b = createFbo(gl, w, h, internalFormat, format, type, filter)
  if (!a || !b) {
    if (a) { gl.deleteFramebuffer(a.fbo); gl.deleteTexture(a.tex) }
    if (b) { gl.deleteFramebuffer(b.fbo); gl.deleteTexture(b.tex) }
    return null
  }
  return {
    w, h,
    read: a,
    write: b,
    swap() { const t = this.read; this.read = this.write; this.write = t },
    destroy() {
      gl.deleteFramebuffer(this.read.fbo); gl.deleteTexture(this.read.tex)
      gl.deleteFramebuffer(this.write.fbo); gl.deleteTexture(this.write.tex)
    },
  }
}

function createCanvas2dFallback(canvas) {
  const ctx = canvas.getContext('2d')
  const plumes = []
  let raf = 0
  let lastNow = 0
  let destroyed = false
  let seepGrad = null
  let theme = themeFromDocument()
  const pal = () => theme.light
    ? { bg: '#f5f0e8', core: '120, 15, 32', mid: '174, 29, 51', edge: '245, 240, 232' }
    : { bg: '#0b0a0b', core: '105, 11, 21', mid: '56, 6, 13', edge: '11, 10, 11' }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const w = Math.max(1, Math.round(window.innerWidth * dpr))
    const h = Math.max(1, Math.round(window.innerHeight * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      seepGrad = null
    }
    if (!plumes.length && ctx) {
      ctx.fillStyle = pal().bg
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
  }

  function swell(x, y, opts = {}) {
    if (destroyed || theme.noGore) return
    const strength = Math.max(0.4, Math.min(2.0, opts.strength ?? 1.0))
    const dirX = opts.dirX ?? 0
    const dirY = opts.dirY ?? 0
    const count = 6
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.7
      const spd = (18 + Math.random() * 44) * strength
      plumes.push({
        x, y,
        vx: Math.cos(a) * spd + dirX * 55,
        vy: Math.sin(a) * spd + dirY * 35,
        r: (38 + Math.random() * 46) * (opts.radius ?? 1.0),
        age: 0,
        life: 6.5 + Math.random() * 3.5,
        alpha: (0.28 + Math.random() * 0.16) * strength,
        swirl: (Math.random() - 0.5) * 1.6,
      })
    }
    if (!raf) {
      lastNow = performance.now()
      raf = requestAnimationFrame(loop)
    }
  }

  function loop(now) {
    raf = 0
    if (destroyed || !ctx || theme.noGore) return
    const c = pal()
    const dt = Math.min(0.05, Math.max(0.004, (now - lastNow) / 1000))
    lastNow = now
    resize()
    const dpr = canvas.width / Math.max(1, window.innerWidth)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = c.bg
    ctx.fillRect(0, 0, window.innerWidth, window.innerHeight)

    for (let i = plumes.length - 1; i >= 0; i--) {
      const p = plumes[i]
      p.age += dt
      if (p.age >= p.life) {
        plumes.splice(i, 1)
        continue
      }
      const drag = Math.pow(0.48, dt)
      const cos = Math.cos(p.swirl * dt)
      const sin = Math.sin(p.swirl * dt)
      const nvx = (p.vx * cos - p.vy * sin) * drag
      const nvy = (p.vx * sin + p.vy * cos) * drag + 4.5 * dt
      p.vx = nvx
      p.vy = nvy
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.r += (26 + p.age * 4) * dt
      const t = p.age / p.life
      const fade = Math.sin(Math.min(1, t * 4) * Math.PI * 0.5) * Math.pow(1 - t, 1.8)
      const a = Math.min(0.42, p.alpha * fade)
      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r)
      grad.addColorStop(0, `rgba(${c.core}, ${a.toFixed(3)})`)
      grad.addColorStop(0.48, `rgba(${c.mid}, ${(a * 0.62).toFixed(3)})`)
      grad.addColorStop(1, `rgba(${c.edge}, 0)`)
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
      ctx.fill()
    }
    // Soft radial dark-red seep right under the top-left FLESH logo (cached gradient)
    if (!seepGrad) {
      seepGrad = ctx.createRadialGradient(29, 29, 0, 29, 29, 210)
      seepGrad.addColorStop(0, `rgba(${theme.light ? c.core : '98, 10, 22'}, 0.30)`)
      seepGrad.addColorStop(0.5, `rgba(${c.mid}, 0.14)`)
      seepGrad.addColorStop(1, `rgba(${c.edge}, 0)`)
    }
    ctx.fillStyle = seepGrad
    ctx.beginPath()
    ctx.arc(29, 29, 210, 0, Math.PI * 2)
    ctx.fill()
    if (plumes.length > 0) raf = requestAnimationFrame(loop)
  }

  let cursorPct = 55
  function setConfig(cfg = {}) {
    if (typeof cfg.cursorPct === 'number' && Number.isFinite(cfg.cursorPct)) {
      cursorPct = Math.max(0, Math.min(100, cfg.cursorPct))
    }
  }

  function stir(x, y, dx, dy) {
    if (destroyed || cursorPct <= 0 || !plumes.length) return
    const gain = 1.75 * (cursorPct / 55)
    const lim = 12 * gain
    for (const p of plumes) {
      const dist = Math.hypot(p.x - x, p.y - y)
      if (dist < p.r * 1.4) {
        const w = 1 - dist / (p.r * 1.4)
        p.vx += Math.max(-lim, Math.min(lim, dx * 0.18 * gain)) * w
        p.vy += Math.max(-lim, Math.min(lim, dy * 0.18 * gain)) * w
      }
    }
  }

  function setTheme(next = {}) {
    const light = !!next.light
    const noGore = !!next.noGore
    if (destroyed || (light === theme.light && noGore === theme.noGore)) return
    theme = { light, noGore }
    seepGrad = null
    canvas.style.display = noGore ? 'none' : ''
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    if (noGore) {
      plumes.length = 0
    } else if (ctx) {
      // Repaints once; keeps animating only while plumes are alive
      loop(performance.now())
    }
  }

  if (theme.noGore) canvas.style.display = 'none'
  resize()
  if (ctx) loop(performance.now())
  window.addEventListener('resize', resize)
  return {
    swell,
    stir,
    setConfig,
    setTheme,
    setLeaks() {},
    swellNorm(nx, ny, opts) { swell(nx * window.innerWidth, ny * window.innerHeight, opts) },
    destroy() {
      destroyed = true
      if (raf) cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
    },
  }
}

const LEAK_SIZE = 3 // points
const LEAK_DYE = 2.5 // a second, in the middle
const LEAK_DYE_LIGHT = 0.7 // on paper the same amount looks far stronger
const LEAK_FALL = 0.1
const BLEED_SIZE = 4 // points
const BLEED_DYE = 2.8
const BLEED_DYE_LIGHT = 0.8
const BLEED_FALL = 0.3
const BLEED_FULL = 450 // points of bar at full strength that use up as much of the budget as three marks
/**
 * The budget that running marks and usage bars share: what each of them gets of its own amount, with `n` marks and `bars`
 * points of bar times their strength. Four marks leak twice as much as one, any number never four times.
 */
export function leakShare(n, seepPct, bars = 0) {
  if (!(n || bars) || !(seepPct > 0)) return 0
  const level = Math.min(1, seepPct / 5) * (0.82 + seepPct / 100 * 1.8) / 0.91
  return 1.1 / (1 + n / 3 + bars / BLEED_FULL) * level
}

export function createBloodFluid(canvas) {
  if (!canvas) return null
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    depth: false,
    stencil: false,
    antialias: false,
    preserveDrawingBuffer: false,
    powerPreference: 'default',
  })
  if (!gl) return createCanvas2dFallback(canvas)

  const extFloat = gl.getExtension('EXT_color_buffer_float')
  const extHalf = gl.getExtension('EXT_color_buffer_half_float')
  if (!extFloat && !extHalf) return createCanvas2dFallback(canvas)

  // RGBA16F is guaranteed texture-filterable in WebGL2 core.
  const texType = gl.HALF_FLOAT
  const internalFmt = gl.RGBA16F
  const filter = gl.LINEAR

  let vs = null, programs = null, velocity = null, dye = null, curlFbo = null, divFbo = null, pressure = null
  let vao = null
  function disposeGlResources() {
    try {
      if (vs) gl.deleteShader(vs)
      if (velocity) velocity.destroy()
      if (dye) dye.destroy()
      if (pressure) pressure.destroy()
      if (curlFbo) { gl.deleteFramebuffer(curlFbo.fbo); gl.deleteTexture(curlFbo.tex) }
      if (divFbo) { gl.deleteFramebuffer(divFbo.fbo); gl.deleteTexture(divFbo.tex) }
      if (vao) gl.deleteVertexArray(vao)
      if (programs) {
        for (const k of Object.keys(programs)) gl.deleteProgram(programs[k].program)
      }
    } catch {}
    vs = null; programs = null; velocity = null; dye = null; curlFbo = null; divFbo = null; pressure = null; vao = null
  }
  try {
    vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
    programs = {
      splatVel: linkProgram(gl, vs, SPLAT_VEL_FRAG),
      splatDye: linkProgram(gl, vs, SPLAT_DYE_FRAG),
      leak: linkProgram(gl, vs, LEAK_FRAG),
      bleed: linkProgram(gl, vs, BLEED_FRAG),
      ambient: linkProgram(gl, vs, AMBIENT_CURL_FRAG),
      curl: linkProgram(gl, vs, CURL_FRAG),
      vorticity: linkProgram(gl, vs, VORTICITY_FRAG),
      divergence: linkProgram(gl, vs, DIVERGENCE_FRAG),
      pressure: linkProgram(gl, vs, PRESSURE_FRAG),
      gradSub: linkProgram(gl, vs, GRAD_SUB_FRAG),
      advect: linkProgram(gl, vs, ADVECT_FRAG),
      display: linkProgram(gl, vs, DISPLAY_FRAG),
    }
    gl.deleteShader(vs)
    vs = null
    vao = gl.createVertexArray()

    const simRes = 192
    const dyeRes = 384
    velocity = createDoubleFbo(gl, simRes, simRes, internalFmt, gl.RGBA, texType, filter)
    dye = createDoubleFbo(gl, dyeRes, dyeRes, internalFmt, gl.RGBA, texType, filter)
    curlFbo = createFbo(gl, simRes, simRes, internalFmt, gl.RGBA, texType, gl.NEAREST)
    divFbo = createFbo(gl, simRes, simRes, internalFmt, gl.RGBA, texType, gl.NEAREST)
    pressure = createDoubleFbo(gl, simRes, simRes, internalFmt, gl.RGBA, texType, gl.NEAREST)
    if (!velocity || !dye || !curlFbo || !divFbo || !pressure) {
      throw new Error('Failed to allocate fluid FBOs')
    }
  } catch (err) {
    disposeGlResources()
    console.warn('WebGL2 blood fluid unavailable, falling back to 2D:', err)
    return createCanvas2dFallback(canvas)
  }

  let destroyed = false
  let contextLost = false
  let raf = 0
  let lastNow = 0
  let simTime = 0
  let activeUntil = 0
  let viewW = Math.max(1, window.innerWidth)
  let viewH = Math.max(1, window.innerHeight)
  let seepPct = 5
  let spreadPct = 65
  const MAX_EMITTERS = 16
  const emitters = []
  let theme = themeFromDocument()
  let warmed = false

  // The only place that (re)starts the frame loop. Business mode never animates.
  function wake() {
    if (raf || destroyed || contextLost || theme.noGore) return
    lastNow = performance.now()
    raf = requestAnimationFrame(loop)
  }

  function setTheme(next = {}) {
    const light = !!next.light
    const noGore = !!next.noGore
    if (destroyed || (light === theme.light && noGore === theme.noGore)) return
    theme = { light, noGore }
    canvas.style.display = noGore ? 'none' : ''
    if (noGore) {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      emitters.length = 0
      activeUntil = 0
      return
    }
    if (contextLost) return
    warmStart()
    renderDisplay()
    wake()
  }

  // ~60 slow steps so a subtle radial crimson halo is already seeping beneath the logo
  function warmStart() {
    if (warmed) return
    warmed = true
    for (let i = 0; i < 60; i++) stepSim(0.06)
  }

  let cursorPct = 55
  function setConfig(cfg = {}) {
    if (typeof cfg.cursorPct === 'number' && Number.isFinite(cfg.cursorPct)) {
      cursorPct = Math.max(0, Math.min(100, cfg.cursorPct))
    }
    if (typeof cfg.seepPct === 'number' && Number.isFinite(cfg.seepPct)) {
      seepPct = Math.max(0, Math.min(100, cfg.seepPct))
    }
    if (typeof cfg.spreadPct === 'number' && Number.isFinite(cfg.spreadPct)) {
      spreadPct = Math.max(0, Math.min(100, cfg.spreadPct))
    }
    wake()
  }

  function bindTex(unit, tex) {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, tex)
  }

  function blit(target) {
    if (target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo)
      gl.viewport(0, 0, target.w, target.h)
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, canvas.width, canvas.height)
    }
    gl.bindVertexArray(vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  function resize() {
    viewW = Math.max(1, window.innerWidth)
    viewH = Math.max(1, window.innerHeight)
    // Fluid dye grid is soft organic liquid (192x108); capping display backing store at <= 960px
    // wide cuts ultrawide/Retina WebGL2 fillrate by up to 16x with zero visible softness loss.
    const maxW = 960
    const dpr = Math.min(window.devicePixelRatio || 1, 1.0)
    let w = Math.max(1, Math.round(viewW * dpr))
    let h = Math.max(1, Math.round(viewH * dpr))
    if (w > maxW) {
      const ratio = maxW / w
      w = maxW
      h = Math.max(1, Math.round(h * ratio))
    }
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      if (!contextLost && !theme.noGore) renderDisplay()
    }
  }

  function renderDisplay() {
    const p = programs.display
    gl.useProgram(p.program)
    bindTex(0, dye.read.tex)
    gl.uniform1i(p.uniforms.uDye, 0)
    gl.uniform2f(p.uniforms.uTexel, 1 / dye.w, 1 / dye.h)
    gl.uniform1i(p.uniforms.uLightMode, theme.light ? 1 : 0)
    gl.uniform1f(p.uniforms.uSpread, 0.55 + (spreadPct / 100) * 1.25)
    blit(null)
  }

  function applyVelOnly(u, v, fx, fy, swirl, radius) {
    const aspect = Math.max(0.25, canvas.width / Math.max(1, canvas.height))
    const pv = programs.splatVel
    gl.useProgram(pv.program)
    bindTex(0, velocity.read.tex)
    gl.uniform1i(pv.uniforms.uTarget, 0)
    gl.uniform2f(pv.uniforms.uPoint, u, v)
    gl.uniform2f(pv.uniforms.uForce, fx, fy)
    gl.uniform1f(pv.uniforms.uSwirl, swirl)
    gl.uniform1f(pv.uniforms.uExpand, 0.0)
    gl.uniform1f(pv.uniforms.uRadius, radius)
    gl.uniform1f(pv.uniforms.uAspect, aspect)
    blit(velocity.write)
    velocity.swap()
  }

  function applySplat(u, v, fx, fy, swirl, amount, radius, seed, expand = 0.16) {
    const aspect = Math.max(0.25, canvas.width / Math.max(1, canvas.height))

    const pv = programs.splatVel
    gl.useProgram(pv.program)
    bindTex(0, velocity.read.tex)
    gl.uniform1i(pv.uniforms.uTarget, 0)
    gl.uniform2f(pv.uniforms.uPoint, u, v)
    gl.uniform2f(pv.uniforms.uForce, fx, fy)
    gl.uniform1f(pv.uniforms.uSwirl, swirl)
    gl.uniform1f(pv.uniforms.uExpand, expand)
    gl.uniform1f(pv.uniforms.uRadius, radius * 1.45)
    gl.uniform1f(pv.uniforms.uAspect, aspect)
    blit(velocity.write)
    velocity.swap()

    const pd = programs.splatDye
    gl.useProgram(pd.program)
    bindTex(0, dye.read.tex)
    gl.uniform1i(pd.uniforms.uTarget, 0)
    gl.uniform2f(pd.uniforms.uPoint, u, v)
    gl.uniform1f(pd.uniforms.uAmount, amount)
    gl.uniform1f(pd.uniforms.uRadius, radius)
    gl.uniform1f(pd.uniforms.uAspect, aspect)
    gl.uniform1f(pd.uniforms.uSeed, seed)
    blit(dye.write)
    dye.swap()
  }

  let readMarks = null, readBars = null
  const drops = new Float32Array(MAX_LEAKS * 3), lines = new Float32Array(MAX_BARS * 4)
  /** Adds to the velocity and the dye, in one pass each. */
  function pour(p, name, data, n, sigma, fall, red) {
    gl.useProgram(p.program)
    gl.uniform1i(p.uniforms.uTarget, 0)
    gl.uniform1i(p.uniforms.uCount, n)
    gl.uniform1f(p.uniforms.uAspect, viewW / viewH)
    data === drops ? gl.uniform3fv(p.uniforms[name], data) : gl.uniform4fv(p.uniforms[name], data)
    for (const [target, value, wide] of [[velocity, [0, -fall], 2], [dye, [red, red * 0.7], 1]]) {
      bindTex(0, target.read.tex)
      gl.uniform2f(p.uniforms.uValue, ...value)
      gl.uniform1f(p.uniforms.uRadius, 2 * (sigma * wide) ** 2)
      blit(target.write)
      target.swap()
    }
  }
  /** What runs out of the quills of running marks and out of usage bars ahead of their pace. It sinks and dissolves. */
  function addLeaks(dt) {
    if (!(seepPct > 0)) return
    const marks = (readMarks?.() ?? []).slice(0, MAX_LEAKS), bars = (readBars?.() ?? []).slice(0, MAX_BARS)
    const each = leakShare(marks.length, seepPct, bars.reduce((sum, b) => sum + (b.to - b.from) / b.size * b.strength, 0))
    const wide = (points, size) => Math.max(points * size / viewH, 1.4 / dye.h)
    if (marks.length) {
      marks.forEach((o, i) => drops.set([o.x / viewW, 1 - o.y / viewH, o.amount * each], i * 3))
      pour(programs.leak, 'uDrops[0]', drops, marks.length, wide(LEAK_SIZE, marks[0].size), LEAK_FALL * dt, (theme.light ? LEAK_DYE_LIGHT : LEAK_DYE) * dt)
    }
    if (bars.length) {
      const p = programs.bleed
      bars.forEach((o, i) => lines.set([o.from / viewW, o.to / viewW, 1 - o.y / viewH, o.amount * each], i * 4))
      gl.useProgram(p.program)
      gl.uniform1f(p.uniforms.uTime, simTime)
      gl.uniform1f(p.uniforms.uPoint, bars[0].size / viewH)
      pour(p, 'uBars[0]', lines, bars.length, wide(BLEED_SIZE, bars[0].size), BLEED_FALL * dt, (theme.light ? BLEED_DYE_LIGHT : BLEED_DYE) * dt)
    }
  }

  function stepSim(dt) {
    simTime += dt

    // 0. Constant slow, thick, isotropic radial blood seepage from beneath the top-left FLESH logo (29px, 29px)
    //    Controlled live by Settings > Flesh sliders (`seepPct`: 0..100, default 5%; `spreadPct`: 0..100, default 65%).
    const spNorm = spreadPct / 100
    if (seepPct > 0) {
      const lu = Math.max(0.008, Math.min(0.25, 29 / viewW))
      const lv = Math.max(0.75, Math.min(0.992, 1 - 29 / viewH))
      // 5% default = ~1.08x slightly faster than previous base; scales smoothly up to vivid arterial surge at 100%
      const speedMult = 0.78 + (seepPct / 100) * 6.0
      const wobble = simTime * (0.18 * Math.min(2.2, 0.8 + speedMult * 0.22))
      const swirl = 0.032 * Math.min(2.5, speedMult) * Math.sin(wobble) * dt
      const amt = (0.44 + 0.14 * spNorm) * Math.min(2.4, 0.82 + (seepPct / 100) * 1.8) * dt
      const rad = 0.0052 + 0.0054 * spNorm
      const expand = 0.072 * speedMult * dt
      applySplat(lu, lv, 0.0, 0.0, swirl, amt, rad, wobble * 0.35, expand)
    }

    // 0b. What runs out of running marks and usage bars
    addLeaks(dt)

    // 1. Continuous thick liquid upwelling emitters (billows organically from click point!)
    for (let i = emitters.length - 1; i >= 0; i--) {
      const em = emitters[i]
      em.age += dt
      const frac = em.age / em.dur
      if (frac >= 1) {
        emitters.splice(i, 1)
        continue
      }
      // Smooth bell-shaped upwelling pulse
      const env = Math.sin(frac * Math.PI)
      const jitterAng = em.seed + em.age * 4.4
      const jx = Math.cos(jitterAng) * 0.008
      const jy = Math.sin(jitterAng) * 0.008
      const fx = (em.dirX * 0.45 + Math.cos(jitterAng * 1.3) * 0.25) * em.strength * env * 1.6 * dt
      const fy = (em.dirY * 0.45 + Math.sin(jitterAng * 1.3) * 0.25) * em.strength * env * 1.6 * dt
      const swirl = em.spin * em.strength * env * 1.8 * dt
      const amt = em.strength * env * 2.4 * dt
      const rad = (0.0042 + frac * 0.0095) * em.radius
      const expand = 0.48 * em.strength * env * dt
      applySplat(em.u + jx, em.v + jy, fx, fy, swirl, amt, rad, em.seed + em.age * 2.2, expand)
    }

    // 2. Ambient slow curl convection keeps blood gently swirling & curling as it diffuses
    {
      const p = programs.ambient
      gl.useProgram(p.program)
      bindTex(0, velocity.read.tex)
      bindTex(1, dye.read.tex)
      gl.uniform1i(p.uniforms.uVelocity, 0)
      gl.uniform1i(p.uniforms.uDye, 1)
      gl.uniform1f(p.uniforms.uTime, simTime)
      gl.uniform1f(p.uniforms.uDt, dt)
      blit(velocity.write)
      velocity.swap()
    }

    // 3. Curl & Vorticity Confinement (rich liquid whorls & smoky folding edges)
    {
      const pc = programs.curl
      gl.useProgram(pc.program)
      bindTex(0, velocity.read.tex)
      gl.uniform1i(pc.uniforms.uVelocity, 0)
      gl.uniform2f(pc.uniforms.uTexel, 1 / velocity.w, 1 / velocity.h)
      blit(curlFbo)

      const pv = programs.vorticity
      gl.useProgram(pv.program)
      bindTex(0, velocity.read.tex)
      bindTex(1, curlFbo.tex)
      gl.uniform1i(pv.uniforms.uVelocity, 0)
      gl.uniform1i(pv.uniforms.uCurl, 1)
      gl.uniform2f(pv.uniforms.uTexel, 1 / velocity.w, 1 / velocity.h)
      gl.uniform1f(pv.uniforms.uStrength, 0.85)
      gl.uniform1f(pv.uniforms.uDt, dt)
      blit(velocity.write)
      velocity.swap()
    }

    // 4. Incompressibility projection (Divergence -> Jacobi Pressure -> Gradient Subtract)
    {
      const pd = programs.divergence
      gl.useProgram(pd.program)
      bindTex(0, velocity.read.tex)
      gl.uniform1i(pd.uniforms.uVelocity, 0)
      gl.uniform2f(pd.uniforms.uTexel, 1 / velocity.w, 1 / velocity.h)
      blit(divFbo)

      const pp = programs.pressure
      gl.useProgram(pp.program)
      gl.uniform2f(pp.uniforms.uTexel, 1 / velocity.w, 1 / velocity.h)
      bindTex(1, divFbo.tex)
      gl.uniform1i(pp.uniforms.uDivergence, 1)
      for (let i = 0; i < 16; i++) {
        bindTex(0, pressure.read.tex)
        gl.uniform1i(pp.uniforms.uPressure, 0)
        blit(pressure.write)
        pressure.swap()
      }

      const pg = programs.gradSub
      gl.useProgram(pg.program)
      bindTex(0, pressure.read.tex)
      bindTex(1, velocity.read.tex)
      gl.uniform1i(pg.uniforms.uPressure, 0)
      gl.uniform1i(pg.uniforms.uVelocity, 1)
      gl.uniform2f(pg.uniforms.uTexel, 1 / velocity.w, 1 / velocity.h)
      blit(velocity.write)
      velocity.swap()
    }

    // 5. Viscous velocity & slow lingering dye advection + gentle molecular diffusion
    {
      const pa = programs.advect
      gl.useProgram(pa.program)
      bindTex(0, velocity.read.tex)
      bindTex(1, velocity.read.tex)
      gl.uniform1i(pa.uniforms.uVelocity, 0)
      gl.uniform1i(pa.uniforms.uSource, 1)
      gl.uniform2f(pa.uniforms.uTexel, 1 / velocity.w, 1 / velocity.h)
      gl.uniform1f(pa.uniforms.uDt, dt)
      gl.uniform1f(pa.uniforms.uDissipation, 0.958)
      gl.uniform1f(pa.uniforms.uDiffuse, 0.055)
      blit(velocity.write)
      velocity.swap()

      bindTex(0, velocity.read.tex)
      bindTex(1, dye.read.tex)
      gl.uniform1i(pa.uniforms.uVelocity, 0)
      gl.uniform1i(pa.uniforms.uSource, 1)
      gl.uniform2f(pa.uniforms.uTexel, 1 / dye.w, 1 / dye.h)
      gl.uniform1f(pa.uniforms.uDt, dt)
      // Wide, velvety diffusion & lingering fade driven live by `spreadPct`
      const dyeDecay = 0.9946 + 0.0036 * spNorm
      const dyeDiff = 0.055 + 0.095 * spNorm
      gl.uniform1f(pa.uniforms.uDissipation, dyeDecay)
      gl.uniform1f(pa.uniforms.uDiffuse, dyeDiff)
      blit(dye.write)
      dye.swap()
    }
  }

  let lastAmbientStepMs = 0
  function loop(now) {
    raf = 0
    if (destroyed || contextLost || theme.noGore) return
    if (document.hidden) {
      lastNow = now
      return
    }
    const isHot = emitters.length > 0 || now < activeUntil
    // Full 60fps during active swells or mouse stirring; gentle ~30fps for slow ambient logo seep
    if (!isHot && now - lastAmbientStepMs < 30) {
      raf = requestAnimationFrame(loop)
      return
    }
    lastAmbientStepMs = now
    const dt = Math.min(0.04, Math.max(0.004, (now - lastNow) / 1000))
    lastNow = now
    stepSim(dt)
    renderDisplay()
    raf = requestAnimationFrame(loop)
  }

  function onVisChange() {
    if (!document.hidden) wake()
  }

  function onContextLost(e) {
    e.preventDefault()
    contextLost = true
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
    }
  }

  // Subtle viscous mouse wake: gently stirs existing blood without adding any new dye
  function stir(clientX, clientY, dx, dy) {
    if (destroyed || contextLost || cursorPct <= 0 || theme.noGore || document.hidden) return
    const speed = Math.hypot(dx, dy)
    if (speed < 0.8) return
    const u = Math.max(0.01, Math.min(0.99, clientX / viewW))
    const v = Math.max(0.01, Math.min(0.99, 1 - clientY / viewH))
    // Clamp velocity impulse so fast cursor flicks stir gently like thick liquid, never splashing wildly
    const cap = Math.min(28, speed) / speed
    // Default 55% => 1.75x force and 1.4x radius over the original subtle wake; 100% => ~3.2x and ~2x
    const level = cursorPct / 55
    const gain = 1.75 * level
    const fx = (dx * cap / viewW) * 1.45 * gain
    const fy = (-dy * cap / viewH) * 1.45 * gain
    const swirl = ((dx - dy) * cap / Math.max(viewW, viewH)) * 0.45 * gain
    applyVelOnly(u, v, fx, fy, swirl, 0.0028 * (0.6 + 0.8 * level))
    const now = performance.now()
    activeUntil = Math.max(activeUntil, now + 1800)
    wake()
  }

  function swell(clientX, clientY, opts = {}) {
    if (destroyed || contextLost || theme.noGore) return
    const u = Math.max(0.02, Math.min(0.98, clientX / viewW))
    const v = Math.max(0.02, Math.min(0.98, 1 - clientY / viewH))
    const strength = Math.max(0.35, Math.min(2.2, opts.strength ?? 1.0))
    const radius = Math.max(0.4, Math.min(2.4, opts.radius ?? 1.0))
    const dirX = opts.dirX ?? 0
    const dirY = -(opts.dirY ?? 0) // WebGL Y is flipped vs CSS Y
    const seed = Math.random() * 6.28318

    // Immediate initial upwelling burst (twin counter-rotating vortex pair + central plume)
    const spin = (Math.random() < 0.5 ? 1 : -1) * (0.42 + Math.random() * 0.28)
    applySplat(u, v, dirX * 0.36 * strength, dirY * 0.36 * strength, spin * strength, 0.85 * strength, 0.0052 * radius, seed)
    // Secondary offset micro-lobe for organic billowing asymmetry
    const offA = seed + 2.1
    applySplat(
      u + Math.cos(offA) * 0.018,
      v + Math.sin(offA) * 0.018,
      (Math.cos(offA) * 0.24 + dirX * 0.22) * strength,
      (Math.sin(offA) * 0.24 + dirY * 0.22) * strength,
      -spin * 0.85 * strength,
      0.55 * strength,
      0.0042 * radius,
      seed + 1.4,
    )

    // Sustained ~420ms liquid seepage emitter right from the click point (bounded to MAX_EMITTERS)
    if (emitters.length >= MAX_EMITTERS) emitters.shift()
    emitters.push({
      u, v,
      dirX, dirY,
      strength,
      radius,
      spin,
      seed,
      age: 0,
      dur: 0.42 + 0.12 * strength,
    })

    const now = performance.now()
    activeUntil = Math.max(activeUntil, now + 13500)
    wake()
  }

  resize()
  if (theme.noGore) {
    canvas.style.display = 'none'
  } else {
    warmStart()
    renderDisplay()
  }
  window.addEventListener('resize', resize)
  document.addEventListener('visibilitychange', onVisChange)
  canvas.addEventListener('webglcontextlost', onContextLost)
  wake()

  return {
    swell,
    stir,
    setConfig,
    setTheme,
    /** Where running marks and usage bars bleed: functions that give the sources of this moment. */
    setLeaks(marks, bars) { readMarks = marks; readBars = bars },
    swellNorm(nx, ny, opts) { swell(nx * viewW, ny * viewH, opts) },
    destroy() {
      destroyed = true
      emitters.length = 0
      if (raf) {
        cancelAnimationFrame(raf)
        raf = 0
      }
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', onVisChange)
      canvas.removeEventListener('webglcontextlost', onContextLost)
      disposeGlResources()
    },
  }
}
