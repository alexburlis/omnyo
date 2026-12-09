export const WINDOW_COUNT = 7;

export const RAIN_SPAN = 0.22;

export const STREAM_REACH_SPAN = 42;

export const KIND = {
  markA: 0,
  windows: 1,
  markB: 2,
  frame: 3,
  field: 4,
  stream: 5,
  markC: 6,
} as const;

export type Kind = (typeof KIND)[keyof typeof KIND];

export type Vec4 = [number, number, number, number];

export type Quad = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface ParticleFrame {
  from: Kind;
  to: Kind;
  t: number;
  time: number;
  intro: number;
  alpha: number;
  colIn: [number, number, number];
  colOut: [number, number, number];
  veil: [number, number, number];
  markA: Vec4;
  markB: Vec4;
  markC: Vec4;
  windows: Vec4[];
  stream: Vec4;
  quad: Quad;
  quadRadius: number;
  pointer: [number, number];
  pointerOn: number;
}

export interface Particles {
  ready: boolean;
  resize: (width: number, height: number, dpr: number) => void;
  render: (frame: ParticleFrame) => void;
  dispose: () => void;
}

const MARK_PATH =
  "M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z";

const MARK_CENTER = 32;

const MARK_SPAN = 49.6;

const RING_INNER = 12.15 / MARK_SPAN;

const RING_OUTER = 24.7 / MARK_SPAN;

const DOT_X = (49.5 - MARK_CENTER) / MARK_SPAN;

const DOT_Y = -(14.5 - MARK_CENTER) / MARK_SPAN;

const BADGE_SCALE = 34;

const float = (value: number) => value.toFixed(5);

const VERTEX = `
precision highp float;
uniform float uFrom;
uniform float uTo;
uniform float uT;
uniform float uTime;
uniform float uIntro;
uniform float uSize;
uniform float uDpr;
uniform float uAlpha;
uniform float uPointerOn;
uniform vec2 uView;
uniform vec2 uPointer;
uniform vec4 uMarkA;
uniform vec4 uMarkB;
uniform vec4 uMarkC;
uniform vec4 uWin[${WINDOW_COUNT}];
uniform vec4 uStream;
uniform vec2 uQuad[4];
uniform float uQuadR;
uniform vec4 uQLen;
uniform vec2 uQMeta;
uniform vec4 uChrome;
uniform vec3 uColIn;
uniform vec3 uColOut;
uniform vec3 uVeil;
uniform vec3 uAccent;
attribute vec3 aMark;
attribute vec4 aWin;
attribute vec4 aSeed;
attribute vec3 aShape;
varying vec3 vColor;
varying float vAlpha;

const float PI = 3.14159265;

float streamGlow = 1.0;
float streamHeat = 0.0;

float ease(float x) {
  float t = clamp(x, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

bool isKind(float value, float kind) {
  return abs(value - kind) < 0.5;
}

vec2 toScene(vec2 s) {
  return vec2(s.x - uView.x * 0.5, uView.y * 0.5 - s.y);
}

vec2 markPos(vec4 m) {
  float c = cos(m.w);
  float s = sin(m.w);
  vec3 p = vec3(aMark.x * c + aMark.z * s, aMark.y, -aMark.x * s + aMark.z * c);
  float persp = 1.0 / (1.0 - p.z * 0.6);
  vec2 wobble = vec2(
    sin(uTime * 0.9 + aSeed.x * 40.0),
    cos(uTime * 0.8 + aSeed.y * 40.0)
  ) * 0.0022;
  return m.xy + (p.xy + wobble) * m.z * persp;
}

vec2 windowPos() {
  vec4 r = uWin[int(aWin.x + 0.5)];
  float u = aWin.y;
  float v = aWin.z;
  vec2 p;
  if (aWin.w < 0.5) {
    float len = 2.0 * (r.z + r.w);
    float d = u * len;
    if (d < r.z) p = vec2(r.x + d, r.y);
    else if (d < r.z + r.w) p = vec2(r.x + r.z, r.y + d - r.z);
    else if (d < 2.0 * r.z + r.w) p = vec2(r.x + r.z - (d - r.z - r.w), r.y + r.w);
    else p = vec2(r.x, r.y + r.w - (d - 2.0 * r.z - r.w));
    vec2 inner = clamp(p, r.xy + uChrome.w, r.xy + r.zw - uChrome.w);
    vec2 bend = p - inner;
    float reach = length(bend);
    if (reach > 0.001) p = inner + bend / reach * uChrome.w;
    p += (aSeed.zw - 0.5) * 1.4;
  } else if (aWin.w < 1.5) {
    p = vec2(r.x + u * r.z, r.y + 30.0 + (v - 0.5) * 1.2);
  } else if (aWin.w < 2.5) {
    p = vec2(r.x + uChrome.w + u * (r.z - 2.0 * uChrome.w), r.y + 3.0 + v * 24.0);
  } else {
    float light = floor(u * 3.0);
    float a = fract(u * 3.0) * 2.0 * PI;
    float rad = sqrt(v) * uChrome.z;
    p = vec2(
      r.x + uChrome.x + light * uChrome.y + cos(a) * rad,
      r.y + 15.0 + sin(a) * rad
    );
  }
  return toScene(p);
}

vec2 dirTo(vec2 a, vec2 b) {
  vec2 d = b - a;
  float l = length(d);
  return l > 0.0001 ? d / l : vec2(1.0, 0.0);
}

float cutAt(vec2 prev, vec2 p, vec2 next) {
  return max(0.0, min(uQuadR, 0.5 * min(length(p - prev), length(next - p))));
}

float bendLength(float cut, vec2 dIn, vec2 dOut) {
  return (2.0 * cut * length(dIn + dOut) + 2.0 * cut) / 3.0;
}

vec4 bendAt(vec2 p, vec2 dIn, vec2 dOut, float cut, float t) {
  vec2 a = p - dIn * cut;
  vec2 b = p + dOut * cut;
  float u = 1.0 - t;
  vec2 tangent = u * dIn + t * dOut;
  float l = length(tangent);
  return vec4(u * u * a + 2.0 * u * t * p + t * t * b, l > 0.0001 ? tangent / l : dIn);
}

float sideLength(vec2 a, vec2 p, vec2 q, vec2 b) {
  vec2 d = dirTo(p, q);
  float cp = cutAt(a, p, q);
  float cq = cutAt(p, q, b);
  return 0.5 * bendLength(cp, dirTo(a, p), d)
    + max(length(q - p) - cp - cq, 0.0)
    + 0.5 * bendLength(cq, d, dirTo(q, b));
}

vec4 sidePoint(float s, vec2 a, vec2 p, vec2 q, vec2 b) {
  vec2 d = dirTo(p, q);
  float cp = cutAt(a, p, q);
  float cq = cutAt(p, q, b);
  float lp = 0.5 * bendLength(cp, dirTo(a, p), d);
  if (s < lp) return bendAt(p, dirTo(a, p), d, cp, 0.5 + 0.5 * s / max(lp, 0.0001));
  s -= lp;
  float straight = max(length(q - p) - cp - cq, 0.0);
  if (s < straight) return vec4(p + d * (cp + s), d);
  s -= straight;
  float lq = 0.5 * bendLength(cq, d, dirTo(q, b));
  return bendAt(q, d, dirTo(q, b), cq, 0.5 * clamp(s / max(lq, 0.0001), 0.0, 1.0));
}

vec2 frameTarget(float settle) {
  vec2 tl = uQuad[0];
  vec2 tr = uQuad[1];
  vec2 br = uQuad[2];
  vec2 bl = uQuad[3];
  if (aShape.x > 0.5) {
    vec4 corner = bendAt(tr, dirTo(br, tr), dirTo(tr, tl), cutAt(br, tr, tl), 0.5);
    vec2 outward = vec2(-corner.w, corner.z);
    vec2 spot = vec2(aMark.x - ${float(DOT_X)}, ${float(DOT_Y)} - aMark.y) * ${float(BADGE_SCALE)};
    return toScene(corner.xy + outward * 2.83 + spot);
  }
  float s = fract(aShape.y - uQMeta.y) * uQMeta.x;
  vec4 edge;
  if (s < uQLen.x) edge = sidePoint(s, br, tr, tl, bl);
  else if (s < uQLen.x + uQLen.y) edge = sidePoint(s - uQLen.x, tr, tl, bl, br);
  else if (s < uQLen.x + uQLen.y + uQLen.z) edge = sidePoint(s - uQLen.x - uQLen.y, tl, bl, br, tr);
  else edge = sidePoint(s - uQLen.x - uQLen.y - uQLen.z, bl, br, tr, tl);
  vec2 outward = vec2(-edge.w, edge.z);
  return toScene(edge.xy + outward * (3.0 + aShape.z * mix(14.0, 1.0, settle)));
}

vec2 fieldPos() {
  vec2 base = (aSeed.xy - 0.5) * uView * 1.12;
  base += vec2(
    sin(uTime * 0.13 + aSeed.z * 30.0),
    cos(uTime * 0.11 + aSeed.w * 30.0)
  ) * 28.0;
  return base;
}

vec2 streamPos() {
  float w = uStream.y - uStream.x;
  float reach = clamp(uStream.w / ${STREAM_REACH_SPAN.toFixed(1)}, 0.0, 1.0);
  float wide = uView.x < 720.0 ? 20.0 : 42.0;
  float t = fract(aSeed.x + uTime * (0.034 + aSeed.y * 0.05));
  float ends = smoothstep(0.0, 1.0, min(t, 1.0 - t) * 4.0);
  float middle = mix(0.4, 1.0, smoothstep(0.0, 1.0, abs(t - 0.5) * 4.0));
  float feed = smoothstep(0.0, 0.1, reach - t) * 0.85 + 0.15;
  float open = ends * middle * mix(feed, 1.0, step(0.999, reach));
  float spread = (aSeed.z + aSeed.w - 1.0) * wide;
  float y = uStream.z + spread * (0.05 + 0.95 * open)
    + sin(t * 18.0 + aSeed.w * 6.2831 + uTime * 0.8) * min(4.0, wide * 0.1) * open;
  vec2 flowing = vec2(uStream.x + t * w, y);

  float head = uStream.x + reach * w;
  float queued = step(reach, t) * (1.0 - step(0.999, reach));
  float orbit = aSeed.w * 6.2831 + uTime * (1.1 + aSeed.y * 2.4);
  float radius = wide * 0.62 * pow(fract(aSeed.x * 7.31 + aSeed.z), 1.7);
  vec2 core = vec2(
    head - radius * 0.35 + cos(orbit) * radius * 1.35,
    uStream.z + sin(orbit) * radius * 0.8
  );
  float lead = smoothstep(0.0, 0.04, reach - t) * (1.0 - queued);
  streamGlow = mix(1.0, step(aSeed.z, 0.16) * 0.95, queued);
  streamHeat = max(queued, (1.0 - lead) * step(t, reach) * 0.85) * (1.0 - step(0.999, reach));
  return mix(flowing, core, queued);
}

vec2 stateAt(float kind) {
  if (kind < 0.5) return markPos(uMarkA);
  if (kind < 1.5) return windowPos();
  if (kind < 2.5) return markPos(uMarkB);
  if (kind < 3.5) return frameTarget(1.0);
  if (kind < 4.5) return fieldPos();
  if (kind < 5.5) return streamPos();
  return markPos(uMarkC);
}

void main() {
  float from = floor(clamp(uFrom, 0.0, 6.0) + 0.5);
  float to = floor(clamp(uTo, 0.0, 6.0) + 0.5);
  float leg = clamp(uT, 0.0, 1.0);
  bool same = from == to;
  bool outline = isKind(to, 3.0) && (isKind(from, 0.0) || isKind(from, 2.0));

  float fp;
  float swirlScale = same ? 0.0 : 1.0;
  vec2 pos;
  if (outline) {
    float f = fract(aShape.y - uQMeta.y);
    float away = min(f, 1.0 - f);
    fp = aShape.x > 0.5
      ? ease((leg - 0.06 - aSeed.y * 0.04) / 0.42)
      : ease((leg - 0.06 - away * 0.48 - aSeed.y * 0.06) / 0.46);
    vec2 base = markPos(from < 0.5 ? uMarkA : uMarkB);
    if (from < 0.5) base.y -= leg * uView.y * 0.7;
    vec2 target = frameTarget(fp);
    vec2 delta = target - base;
    float reach = max(length(delta), 1.0);
    float sway = sin(fp * PI) * (aSeed.z - 0.5) * min(90.0, reach * 0.25);
    pos = mix(base, target, fp) + vec2(-delta.y, delta.x) / reach * sway;
    swirlScale = 0.12;
  } else {
    bool rain = from < 0.5 && isKind(to, 1.0);
    float order = rain ? (aWin.x / ${WINDOW_COUNT}.0) * 0.85 + aSeed.y * 0.15 : aSeed.y;
    float span = rain ? ${RAIN_SPAN.toFixed(2)} : 0.55;
    fp = same ? 0.0 : ease((leg - order * (1.0 - span)) / span);
    if (fp <= 0.0) pos = stateAt(from);
    else if (fp >= 1.0) pos = stateAt(to);
    else pos = mix(stateAt(from), stateAt(to), fp);
  }

  float swirl = sin(fp * PI) * (30.0 + aSeed.z * 150.0) * swirlScale;
  float angle = aSeed.w * 6.2831 + fp * 2.6;
  pos += vec2(cos(angle), sin(angle)) * swirl;

  float ip = clamp((uIntro - aSeed.x * 0.5) / 0.5, 0.0, 1.0);
  ip = 1.0 - pow(1.0 - ip, 3.0);
  if (ip < 1.0) pos = mix(fieldPos() * 1.25, pos, ip);
  pos += vec2(cos(angle), sin(angle)) * sin(ip * PI) * 60.0 * aSeed.z;

  vec2 away = pos - uPointer;
  float dist = length(away);
  pos += away / max(dist, 1.0) * uPointerOn * 38.0 * smoothstep(130.0, 0.0, dist);

  float rest = 1.0 - fp;
  float winWeight = (isKind(from, 1.0) ? rest : 0.0) + (isKind(to, 1.0) ? fp : 0.0);
  float fieldWeight = (isKind(from, 4.0) ? rest : 0.0) + (isKind(to, 4.0) ? fp : 0.0);
  float streamWeight = (isKind(from, 5.0) ? rest : 0.0) + (isKind(to, 5.0) ? fp : 0.0);
  float interior = step(1.5, aWin.w) * step(aWin.w, 2.5);

  gl_Position = vec4(pos / (uView * 0.5), 0.0, 1.0);
  gl_PointSize = uSize * uDpr * (0.6 + aSeed.w * 0.75) * (1.0 + aShape.x * 0.2) * (1.0 - fieldWeight * 0.25);
  float inside = 1.0 - smoothstep(uVeil.z - 1.5, uVeil.z + 1.5, length(pos - uVeil.xy));
  float light = floor(aWin.y * 3.0);
  vec3 lightColor = light < 0.5
    ? vec3(1.0, 0.373, 0.341)
    : (light < 1.5 ? vec3(0.996, 0.737, 0.18) : vec3(0.157, 0.784, 0.251));
  vec3 accent = mix(uAccent, lightColor, winWeight * step(2.5, aWin.w));
  vColor = mix(mix(uColOut, uColIn, inside), accent, max(aShape.x, streamHeat * streamWeight));
  vAlpha = uAlpha * (0.55 + 0.45 * aSeed.z) * mix(1.0, 0.42, interior * winWeight)
    * mix(1.0, streamGlow, streamWeight);
  if (vAlpha <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const FRAGMENT = `
precision mediump float;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  gl_FragColor = vec4(vColor, (1.0 - smoothstep(0.55, 1.0, d)) * vAlpha);
}
`;

function sampleMark(count: number, accentShare: number) {
  const SIZE = 128;
  const SCALE = SIZE / 64;
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");

  if (!ctx) throw new Error("2D canvas is unavailable");
  const ring = new Path2D(MARK_PATH);
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.fillStyle = "#fff";
  ctx.fill(ring);
  const mask = ctx.getImageData(0, 0, SIZE, SIZE).data;

  const inside = (x: number, y: number) => {
    const ix = Math.floor(x * SCALE);
    const iy = Math.floor(y * SCALE);

    if (ix < 0 || ix >= SIZE || iy < 0 || iy >= SIZE) return false;

    return (mask[(iy * SIZE + ix) * 4 + 3] ?? 0) > 96;
  };

  const dot = { x: 49.5, y: 14.5, r: 6.5 };
  const marks = new Float32Array(count * 3);
  const accents = new Uint8Array(count);
  const accentCount = Math.round(count * accentShare);

  const store = (index: number, x: number, y: number) => {
    marks[index * 3] = (x - MARK_CENTER) / MARK_SPAN;
    marks[index * 3 + 1] = -(y - MARK_CENTER) / MARK_SPAN;
    marks[index * 3 + 2] = (Math.random() - 0.5) * 0.09;
  };

  for (let i = 0; i < accentCount; i++) {
    const a = Math.random() * Math.PI * 2;

    const r =
      Math.random() < 0.3
        ? dot.r - Math.random() * 0.3
        : Math.sqrt(Math.random()) * dot.r;

    store(i, dot.x + Math.cos(a) * r, dot.y + Math.sin(a) * r);
    accents[i] = 1;
  }

  for (let i = accentCount; i < count; i++) {
    const edge = Math.random() < 0.3;

    for (let tries = 0; ; tries++) {
      let x: number;
      let y: number;

      if (edge) {
        const a = Math.random() * Math.PI * 2;
        const outer = Math.random() < 0.62;

        const r = outer
          ? 24.7 - Math.random() * 0.35
          : 12.15 + Math.random() * 0.35;

        x = MARK_CENTER + Math.cos(a) * r;
        y = MARK_CENTER + Math.sin(a) * r;
      } else {
        x = 7 + Math.random() * 50;
        y = 7 + Math.random() * 50;
      }

      if (inside(x, y) || (tries > 32 && ctx.isPointInPath(ring, x, y))) {
        store(i, x, y);
        break;
      }
    }
  }

  return { marks, accents };
}

const STRIDE = 14;

function buildDots(count: number) {
  const { marks, accents } = sampleMark(count, 0.1);
  const data = new Float32Array(count * STRIDE);
  const ring: { index: number; angle: number }[] = [];

  for (let i = 0; i < count; i++) {
    const roll = Math.random();
    const accent = accents[i] === 1;
    const x = marks[i * 3] ?? 0;
    const y = marks[i * 3 + 1] ?? 0;
    const o = i * STRIDE;
    const angle = (Math.atan2(y, x) / (Math.PI * 2) + 1) % 1;
    data[o] = x;
    data[o + 1] = y;
    data[o + 2] = marks[i * 3 + 2] ?? 0;
    data[o + 3] = accent
      ? i % WINDOW_COUNT
      : Math.floor(Math.random() * WINDOW_COUNT);
    data[o + 4] = Math.random();
    data[o + 5] = Math.random();
    data[o + 6] = accent ? 3 : roll < 0.6 ? 0 : roll < 0.7 ? 1 : 2;
    data[o + 7] = Math.random();
    data[o + 8] = Math.random();
    data[o + 9] = Math.random();
    data[o + 10] = Math.random();
    data[o + 11] = accent ? 1 : 0;
    data[o + 12] = angle;
    data[o + 13] =
      (Math.hypot(x, y) - RING_INNER) / (RING_OUTER - RING_INNER) - 0.5;

    if (!accent) ring.push({ index: i, angle });
  }

  // INVARIANT: ring dots spread evenly by angle rank so the mark's notch closes into an unbroken outline.
  ring
    .sort((first, second) => first.angle - second.angle)
    .forEach((dot, rank) => {
      data[dot.index * STRIDE + 12] = (rank + 0.5) / ring.length;
    });

  return data;
}

const UNIFORMS = [
  "uFrom",
  "uTo",
  "uT",
  "uTime",
  "uIntro",
  "uSize",
  "uDpr",
  "uAlpha",
  "uPointerOn",
  "uView",
  "uPointer",
  "uMarkA",
  "uMarkB",
  "uMarkC",
  "uWin",
  "uStream",
  "uQuad",
  "uQuadR",
  "uQLen",
  "uQMeta",
  "uChrome",
  "uColIn",
  "uColOut",
  "uVeil",
  "uAccent",
] as const;

type UniformName = (typeof UNIFORMS)[number];

const idle: Particles = {
  ready: false,
  resize: () => {},
  render: () => {},
  dispose: () => {},
};

export function createParticles(
  canvas: HTMLCanvasElement,
  count: number,
): Particles {
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: "high-performance",
  });

  if (!gl) {
    console.error("Particle field: WebGL is unavailable");

    return idle;
  }

  const shaders: WebGLShader[] = [];

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);

    if (!shader) return null;
    shaders.push(shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    console.error("Particle field: shader failed", gl.getShaderInfoLog(shader));

    return null;
  };

  const vertex = compile(gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();

  const release = () => {
    gl.deleteProgram(program);

    for (const shader of shaders) gl.deleteShader(shader);
  };

  if (!vertex || !fragment || !program) {
    release();

    return idle;
  }

  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error(
      "Particle field: program failed",
      gl.getProgramInfoLog(program),
    );
    release();

    return idle;
  }

  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, buildDots(count), gl.STATIC_DRAW);

  const attribute = (name: string, size: number, offset: number) => {
    const location = gl.getAttribLocation(program, name);

    if (location < 0) return;
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(
      location,
      size,
      gl.FLOAT,
      false,
      STRIDE * 4,
      offset * 4,
    );
  };

  attribute("aMark", 3, 0);
  attribute("aWin", 4, 3);
  attribute("aSeed", 4, 7);
  attribute("aShape", 3, 11);

  const at = Object.fromEntries(
    UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)]),
  ) as Record<UniformName, WebGLUniformLocation | null>;

  const windows = new Float32Array(WINDOW_COUNT * 4);
  const qLen = new Float32Array(4);
  const qMeta = new Float32Array([1, 0]);
  const lastQuad = new Float32Array(8);
  let lastQuadR = NaN;

  const measureQuad = (
    q: readonly [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ],
    radius: number,
  ) => {
    const dir = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
    ): [number, number] => {
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);

      return len > 0.0001 ? [dx / len, dy / len] : [1, 0];
    };

    const cut = (
      px: number,
      py: number,
      cx: number,
      cy: number,
      nx: number,
      ny: number,
    ) =>
      Math.max(
        0,
        Math.min(
          radius,
          0.5 *
            Math.min(
              Math.hypot(cx - px, cy - py),
              Math.hypot(nx - cx, ny - cy),
            ),
        ),
      );

    const bendLen = (
      c: number,
      dIn: [number, number],
      dOut: [number, number],
    ) => (2 * c * Math.hypot(dIn[0] + dOut[0], dIn[1] + dOut[1]) + 2 * c) / 3;

    const side = (iA: number, iP: number, iQ: number, iB: number) => {
      const ax = q[iA * 2] ?? 0;
      const ay = q[iA * 2 + 1] ?? 0;
      const px = q[iP * 2] ?? 0;
      const py = q[iP * 2 + 1] ?? 0;
      const qx = q[iQ * 2] ?? 0;
      const qy = q[iQ * 2 + 1] ?? 0;
      const bx = q[iB * 2] ?? 0;
      const by = q[iB * 2 + 1] ?? 0;
      const d = dir(px, py, qx, qy);
      const cp = cut(ax, ay, px, py, qx, qy);
      const cq = cut(px, py, qx, qy, bx, by);

      return (
        0.5 * bendLen(cp, dir(ax, ay, px, py), d) +
        Math.max(Math.hypot(qx - px, qy - py) - cp - cq, 0) +
        0.5 * bendLen(cq, d, dir(qx, qy, bx, by))
      );
    };

    const l0 = side(2, 1, 0, 3);
    const l1 = side(1, 0, 3, 2);
    const l2 = side(0, 3, 2, 1);
    const l3 = side(3, 2, 1, 0);
    const total = Math.max(l0 + l1 + l2 + l3, 0.001);

    qLen[0] = l0;
    qLen[1] = l1;
    qLen[2] = l2;
    qLen[3] = l3;
    qMeta[0] = total;
    qMeta[1] = (0.5 * l3) / total;
  };

  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(
    gl.SRC_ALPHA,
    gl.ONE_MINUS_SRC_ALPHA,
    gl.ONE,
    gl.ONE_MINUS_SRC_ALPHA,
  );
  gl.clearColor(0, 0, 0, 0);
  gl.uniform3f(at.uAccent, 1, 0.32, 0.1);

  const resize = (width: number, height: number, dpr: number) => {
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(at.uView, width, height);
    gl.uniform1f(at.uDpr, dpr);
    gl.uniform1f(at.uSize, width < 720 ? 1.7 : 2.1);

    if (width <= 820) gl.uniform4f(at.uChrome, 13, 13, 3, 8);
    else gl.uniform4f(at.uChrome, 15, 16, 3.8, 10);
  };

  const render = (frame: ParticleFrame) => {
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (frame.alpha <= 0) return;
    gl.uniform1f(at.uFrom, frame.from);
    gl.uniform1f(at.uTo, frame.to);
    gl.uniform1f(at.uT, frame.t);
    gl.uniform1f(at.uTime, frame.time);
    gl.uniform1f(at.uIntro, frame.intro);
    gl.uniform1f(at.uAlpha, frame.alpha);
    gl.uniform3fv(at.uColIn, frame.colIn);
    gl.uniform3fv(at.uColOut, frame.colOut);
    gl.uniform3fv(at.uVeil, frame.veil);
    gl.uniform4fv(at.uMarkA, frame.markA);
    gl.uniform4fv(at.uMarkB, frame.markB);
    gl.uniform4fv(at.uMarkC, frame.markC);
    frame.windows
      .slice(0, WINDOW_COUNT)
      .forEach((rect, index) => windows.set(rect, index * 4));
    gl.uniform4fv(at.uWin, windows);
    gl.uniform4fv(at.uStream, frame.stream);

    if (
      frame.quadRadius !== lastQuadR ||
      frame.quad.some((value, index) => value !== lastQuad[index])
    ) {
      lastQuadR = frame.quadRadius;
      lastQuad.set(frame.quad);
      measureQuad(frame.quad, frame.quadRadius);
    }

    gl.uniform2fv(at.uQuad, frame.quad);
    gl.uniform1f(at.uQuadR, frame.quadRadius);
    gl.uniform4fv(at.uQLen, qLen);
    gl.uniform2fv(at.uQMeta, qMeta);
    gl.uniform2fv(at.uPointer, frame.pointer);
    gl.uniform1f(at.uPointerOn, frame.pointerOn);
    gl.drawArrays(gl.POINTS, 0, count);
  };

  const dispose = () => {
    gl.deleteBuffer(buffer);
    release();
  };

  return { ready: true, resize, render, dispose };
}
