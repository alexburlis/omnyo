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

const RING_INNER = 12.15 / MARK_SPAN;

const RING_OUTER = 24.7 / MARK_SPAN;

const DOT_X = (49.5 - MARK_CENTER) / MARK_SPAN;

const DOT_Y = -(14.5 - MARK_CENTER) / MARK_SPAN;

const FRAME_RADIUS = 12;

const BADGE_SCALE = 34;

const CORNER_X = [1, -1, -1, 1] as const;

const CORNER_Y = [-1, -1, 1, 1] as const;

const edgePoint = (
  u: number,
  [left, top, w, h]: Vec4,
): [number, number, number, number] => {
  const r = Math.min(FRAME_RADIUS, w / 2, h / 2);
  const sw = w - 2 * r;
  const sh = h - 2 * r;
  const arc = (Math.PI * r) / 2;
  const cx = left + w / 2;
  const cy = top + h / 2;
  let s = (u * (2 * (sw + sh) + 4 * arc) + sh / 2) % (2 * (sw + sh) + 4 * arc);

  for (let k = 0; k < 4; k++) {
    const phi = (k * Math.PI) / 2;
    const nx = Math.cos(phi);
    const ny = -Math.sin(phi);
    const edge = k % 2 === 0 ? sh : sw;
    const prev = (k + 3) % 4;

    if (s <= edge) {
      return [
        cx + (CORNER_X[prev] * sw) / 2 + r * nx + ny * s,
        cy + (CORNER_Y[prev] * sh) / 2 + r * ny - nx * s,
        nx,
        ny,
      ];
    }

    s -= edge;

    if (s <= arc && r > 0) {
      const a = phi + s / r;

      return [
        cx + (CORNER_X[k] * sw) / 2 + r * Math.cos(a),
        cy + (CORNER_Y[k] * sh) / 2 - r * Math.sin(a),
        Math.cos(a),
        -Math.sin(a),
      ];
    }

    s -= arc;
  }

  return [left + w, cy, 1, 0];
};

export function createParticles(canvas: HTMLCanvasElement, count: number) {
  const ctx = canvas.getContext("2d");

  if (!ctx) throw new Error("Particle canvas unavailable");
  const { marks, accents } = sampleMark(count, 0.1);

  const dots = Array.from({ length: count }, (_, i) => {
    const x = marks[3 * i] ?? 0;
    const y = marks[3 * i + 1] ?? 0;

    return {
      x,
      y,
      z: marks[3 * i + 2] ?? 0,
      accent: accents[i] === 1,
      a: Math.random(),
      b: Math.random(),
      c: Math.random(),
      u: (Math.atan2(y, x) / (Math.PI * 2) + 1) % 1,
      band: (Math.hypot(x, y) - RING_INNER) / (RING_OUTER - RING_INNER) - 0.5,
    };
  });

  // INVARIANT: ring dots spread evenly by angle so the mark's notch closes into an unbroken window edge.
  dots
    .filter((dot) => !dot.accent)
    .sort((first, second) => first.u - second.u)
    .forEach((dot, rank, ring) => {
      dot.u = (rank + 0.5) / ring.length;
    });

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
    const round = Math.min(FRAME_RADIUS, w / 2, h / 2);
    const cornerInset = round * (1 - Math.SQRT1_2);
    const lap = 2 * (w + h) - 8 * round + 2 * Math.PI * round;

    // INVARIANT: the outline draws outward from the corner where the mark's dot lands.
    const badgeU = lap > 0 ? (h / 2 - round + (Math.PI * round) / 4) / lap : 0;

    ctx.globalAlpha = f.alpha * 0.87;

    for (const d of dots) {
      const enter = ease((f.intro - d.b * 0.45) / 0.55);

      const spreadX = (d.a - 0.5) * width,
        spreadY = (d.b - 0.5) * height;

      let x = mx + (d.x * cos + d.z * sin) * size,
        y = my + d.y * size;

      if (f.stage < 3) {
        const fade = 1 - ease((f.stage - 0.84 - d.c * 0.06) / 0.1);

        if (fade <= 0) continue;

        const away = Math.abs(d.u - badgeU);

        const t =
          w <= 0
            ? 0
            : d.accent
              ? ease((f.stage - 0.06 - d.b * 0.04) / 0.42)
              : ease(
                  (f.stage -
                    0.06 -
                    Math.min(away, 1 - away) * 0.48 -
                    d.b * 0.06) /
                    0.46,
                );

        y -= Math.min(1, f.stage) * height * 0.7;

        if (t > 0) {
          let tx: number, ty: number;

          if (d.accent) {
            tx = left + w - cornerInset + 2 + (d.x - DOT_X) * BADGE_SCALE;
            ty = top + cornerInset - 2 - (d.y - DOT_Y) * BADGE_SCALE;
          } else {
            const [ex, ey, nx, ny] = edgePoint(d.u, f.frame);
            const offset = 3 + d.band * mix(14, 1, t);
            tx = ex + nx * offset;
            ty = ey + ny * offset;
          }

          const targetX = tx - width / 2,
            targetY = height / 2 - ty;

          const dx = targetX - x,
            dy = targetY - y,
            reach = Math.hypot(dx, dy) || 1;

          const sway =
            Math.sin(t * Math.PI) * (d.c - 0.5) * Math.min(90, reach * 0.25);

          x = mix(x, targetX, t) - (dy / reach) * sway;
          y = mix(y, targetY, t) + (dx / reach) * sway;
        }

        ctx.globalAlpha = f.alpha * 0.87 * fade;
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
