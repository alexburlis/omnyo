export const WINDOW_COUNT = 7;

export const RAIN_SPAN = 0.22;

export const STREAM_REACH_SPAN = 42;

const MARK_PATH =
  "M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z";

const MARK_CENTER = 32;

const MARK_SPAN = 49.6;

export type Vec4 = [number, number, number, number];

export interface ParticleFrame {
  stage: number;
  time: number;
  intro: number;
  alpha: number;
  colIn: [number, number, number];
  colOut: [number, number, number];
  veil: [number, number, number];
  markA: Vec4;
  markC: Vec4;
  stream: Vec4;
  frame: Vec4;
  pointer: [number, number];
  pointerOn: number;
}

function sampleMark(count: number, accentShare: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 4;
  const ctx = canvas.getContext("2d");

  if (!ctx) throw new Error("2D canvas is unavailable");
  const ring = new Path2D(MARK_PATH);
  const dot = { x: 49.5, y: 14.5, r: 6.5 };
  const marks = new Float32Array(count * 3);
  const accents = new Float32Array(count);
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

    for (;;) {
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

      if (ctx.isPointInPath(ring, x, y)) {
        store(i, x, y);
        break;
      }
    }
  }

  return { marks, accents };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const ease = (value: number) => {
  const t = Math.max(0, Math.min(1, value));

  return t * t * (3 - 2 * t);
};

export function createParticles(canvas: HTMLCanvasElement, count: number) {
  const ctx = canvas.getContext("2d");

  if (!ctx) throw new Error("Particle canvas unavailable");
  const { marks, accents } = sampleMark(count, 0.1);

  const dots = Array.from({ length: count }, (_, i) => ({
    x: marks[3 * i] ?? 0,
    y: marks[3 * i + 1] ?? 0,
    z: marks[3 * i + 2] ?? 0,
    accent: accents[i] === 1,
    a: Math.random(),
    b: Math.random(),
    c: Math.random(),
  }));

  let width = 0,
    height = 0;

  const resize = (w: number, h: number, dpr: number) => {
    width = w;
    height = h;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const render = (f: ParticleFrame) => {
    ctx.clearRect(0, 0, width, height);

    if (f.alpha <= 0) return;
    const [left, top, w, h] = f.frame;
    const [mx, my, size, angle] = f.stage < 3 ? f.markA : f.markC;

    const cos = Math.cos(angle),
      sin = Math.sin(angle);

    const rgb = (channels: readonly number[]) =>
      "rgb(" + channels.map((n) => Math.round(n * 255)).join(" ") + ")";

    const inside = rgb(f.colIn),
      outside = rgb(f.colOut);

    const [vx, vy, vr] = f.veil;
    ctx.globalAlpha = f.alpha * 0.87;

    for (const d of dots) {
      const enter = ease((f.intro - d.b * 0.45) / 0.55);

      const spreadX = (d.a - 0.5) * width,
        spreadY = (d.b - 0.5) * height;

      let x = mx + (d.x * cos + d.z * sin) * size,
        y = my + d.y * size;

      if (f.stage < 3) {
        const gather = ease((f.stage - 0.3 - d.b * 0.09) / (0.7 - d.b * 0.09));

        if (d.a > 0.19 && gather >= 1) continue;

        const sideX = d.x >= 0 ? 1 : -1,
          sideY = d.y >= 0 ? -1 : 1;

        const arm = d.b * d.b * Math.min(w * 0.14, 65);

        const cx =
          left + (sideX > 0 ? w : 0) + sideX * (7 - (d.c > 0.5 ? arm : 0));

        const cy =
          top + (sideY > 0 ? h : 0) + sideY * (7 - (d.c <= 0.5 ? arm : 0));

        const fall = Math.max(0, f.stage - 1);
        x =
          mix(x, cx - width / 2 + Math.sin(d.c * 31 + f.time) * 2.2, gather) +
          fall * Math.sin(d.b * 14 + fall * 4) * 32;
        y =
          mix(
            y - Math.min(1, f.stage) * height * 0.7,
            height / 2 - cy + Math.cos(d.b * 31 + f.time) * 2.2,
            gather,
          ) -
          fall * fall * height * (0.9 + d.c);
        ctx.globalAlpha = f.alpha * 0.87 * (d.a > 0.19 ? 1 - gather : 1);
      } else {
        const t = (d.a + f.time * (0.03 + d.c * 0.045)) % 1;
        const streamX = mix(f.stream[0], f.stream[1], t);

        const streamY =
          f.stream[2] +
          (d.b - 0.5) * Math.min(f.stream[3], 36) * Math.sin(t * Math.PI);

        if (f.stage <= 4) {
          x = mix(spreadX, streamX, ease(f.stage - 3));
          y = mix(spreadY, streamY, ease(f.stage - 3));
        } else {
          x = mix(streamX, x, ease(f.stage - 4));
          y = mix(streamY, y, ease(f.stage - 4));
        }
      }

      x = mix(spreadX, x, enter);
      y = mix(spreadY, y, enter);

      if (f.pointerOn > 0.01) {
        const dx = x - f.pointer[0],
          dy = y - f.pointer[1],
          dist = Math.hypot(dx, dy);

        const push =
          (f.pointerOn * 30 * ease(1 - dist / 120)) / Math.max(1, dist);

        x += dx * push;
        y += dy * push;
      }

      ctx.fillStyle = d.accent
        ? "#ff521a"
        : (x - vx) ** 2 + (y - vy) ** 2 < vr * vr
          ? inside
          : outside;
      const radius = 0.65 + d.c * 0.65;
      ctx.beginPath();
      ctx.arc(width / 2 + x, height / 2 - y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  return { resize, render };
}
