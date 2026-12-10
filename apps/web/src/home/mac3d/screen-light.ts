import {
  CanvasTexture,
  ClampToEdgeWrapping,
  LinearFilter,
  SRGBColorSpace,
} from "three";

export type ScreenScene = "import" | "answer" | "check" | "board";

const MAP_W = 256;

const HALF_H = 80;

const MAP_H = HALF_H * 2;

const PAD = 32;

type Paint = CanvasRenderingContext2D;

function fill(
  ctx: Paint,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string | CanvasGradient,
) {
  ctx.fillStyle = color;
  ctx.fillRect(x * MAP_W, y * HALF_H, w * MAP_W, h * HALF_H);
}

/** Paints a truthful, balanced spatial radiance source for the active `<Desk />` mockup. */
function paintSource(ctx: Paint, scene: ScreenScene, dark: boolean) {
  const bg = dark ? "#30333c" : "#ffffff";
  const chrome = dark ? "#22242b" : "#e4e2dd";
  const side = dark ? "#2a2d35" : "#eceae5";
  const card = dark ? "#454955" : "#ffffff";
  const cardHi = dark ? "#545966" : "#f6f5f2";
  const seam = dark ? "#383c47" : "#d8d6d1";
  const line = dark ? "#6e7484" : "#babcc4";
  const ink = dark ? "#9ea4b2" : "#2a2c33";
  const attn = dark ? "#8c7654" : "#e0b068";
  const attnWash = dark ? "#423b32" : "#f6e5cb";
  const ok = dark ? "#4d7867" : "#62ba90";
  const urgent = dark ? "#7d5548" : "#dd7e5a";

  fill(ctx, 0, 0, 1, 1, bg);

  const bar = ctx.createLinearGradient(0, 0, MAP_W, 0);

  if (dark) {
    bar.addColorStop(0, "#2b1d18");
    bar.addColorStop(0.55, "#1b1d28");
    bar.addColorStop(1, "#16242d");
  } else {
    bar.addColorStop(0, "#ebe3dc");
    bar.addColorStop(0.55, "#e4e6f0");
    bar.addColorStop(1, "#dde6ea");
  }

  fill(ctx, 0, 0, 1, 0.042, bar);
  fill(ctx, 0, 0.042, 1, 0.056, chrome);
  fill(ctx, 0, 0.042, 0.046, 0.93, chrome);
  fill(ctx, 0.046, 0.972, 0.954, 0.028, chrome);

  fill(ctx, 0.014, 0.12, 0.022, 0.036, attn);
  fill(ctx, 0.011, 0.28, 0.024, 0.048, attnWash);
  fill(ctx, 0.011, 0.35, 0.024, 0.048, dark ? "#4b5272" : "#dfe2f5");

  fill(ctx, 0.45, 0.955, 0.1, 0.035, seam);
  fill(ctx, 0.458, 0.963, 0.018, 0.019, attn);

  if (scene === "import") {
    fill(ctx, 0.046, 0.098, 0.234, 0.874, side);
    fill(ctx, 0.06, 0.46, 0.19, 0.048, seam);
    fill(ctx, 0.33, 0.25, 0.55, 0.43, card);
    fill(ctx, 0.33, 0.25, 0.55, 0.055, cardHi);

    for (let i = 0; i < 6; i++) {
      const ry = 0.32 + i * 0.056;
      fill(ctx, 0.345, ry + 0.042, 0.52, 0.008, seam);
      fill(ctx, 0.36, ry + 0.012, 0.42, 0.018, line);
    }

    fill(ctx, 0.335, 0.71, 0.11, 0.06, ink);

    return;
  }

  if (scene === "answer") {
    fill(ctx, 0.046, 0.098, 0.228, 0.874, side);
    fill(ctx, 0.056, 0.16, 0.204, 0.062, attnWash);
    fill(ctx, 0.064, 0.178, 0.02, 0.028, attn);
    fill(ctx, 0.056, 0.236, 0.204, 0.064, attnWash);
    fill(ctx, 0.064, 0.254, 0.02, 0.028, attn);

    for (let i = 0; i < 6; i++) {
      fill(ctx, 0.066, 0.35 + i * 0.062, 0.175, 0.024, seam);
    }

    fill(ctx, 0.46, 0.14, 0.42, 0.072, cardHi);
    fill(ctx, 0.35, 0.235, 0.52, 0.024, line);
    fill(ctx, 0.35, 0.285, 0.46, 0.022, line);
    fill(ctx, 0.36, 0.335, 0.49, 0.022, seam);
    fill(ctx, 0.36, 0.39, 0.44, 0.022, seam);

    fill(ctx, 0.36, 0.55, 0.54, 0.35, card);
    fill(ctx, 0.36, 0.55, 0.54, 0.06, cardHi);
    fill(ctx, 0.376, 0.568, 0.016, 0.026, attn);
    fill(ctx, 0.4, 0.57, 0.16, 0.024, attnWash);
    fill(ctx, 0.38, 0.65, 0.5, 0.075, cardHi);
    fill(ctx, 0.38, 0.745, 0.46, 0.055, seam);
    fill(ctx, 0.78, 0.84, 0.11, 0.06, ink);

    return;
  }

  if (scene === "check") {
    fill(ctx, 0.046, 0.098, 0.228, 0.874, side);
    fill(ctx, 0.056, 0.165, 0.205, 0.054, attnWash);
    fill(ctx, 0.064, 0.18, 0.018, 0.026, attn);

    for (let i = 0; i < 6; i++) {
      fill(
        ctx,
        0.056,
        0.265 + i * 0.072,
        0.205,
        0.048,
        i === 2 ? cardHi : seam,
      );
    }

    fill(ctx, 0.46, 0.048, 0.21, 0.04, ok);
    fill(ctx, 0.36, 0.16, 0.38, 0.044, cardHi);
    fill(ctx, 0.36, 0.225, 0.32, 0.024, line);
    fill(ctx, 0.36, 0.268, 0.38, 0.024, line);

    for (let i = 0; i < 3; i++) {
      const ry = 0.318 + i * 0.036;
      fill(ctx, 0.36, ry, 0.28, 0.018, line);
      fill(ctx, 0.66, ry, 0.06, 0.02, ok);
    }

    fill(ctx, 0.36, 0.43, 0.32, 0.036, seam);
    fill(ctx, 0.36, 0.48, 0.32, 0.038, line);
    fill(ctx, 0.36, 0.535, 0.38, 0.042, cardHi);

    fill(ctx, 0.38, 0.77, 0.38, 0.14, card);
    fill(ctx, 0.39, 0.785, 0.36, 0.056, cardHi);
    fill(ctx, 0.42, 0.86, 0.09, 0.036, urgent);

    return;
  }

  fill(ctx, 0.046, 0.098, 0.634, 0.874, side);
  fill(ctx, 0.57, 0.13, 0.1, 0.045, ink);

  for (let col = 0; col < 4; col++) {
    const cx = 0.056 + col * 0.156;
    const rows = col === 0 ? 3 : col === 2 ? 3 : 2;

    for (let row = 0; row < rows; row++) {
      const cy = 0.2 + row * 0.175;
      fill(ctx, cx, cy, 0.142, 0.15, card);
      fill(
        ctx,
        cx + 0.012,
        cy + 0.11,
        0.026,
        0.022,
        col >= 1 && row === 0 ? urgent : line,
      );
    }
  }

  fill(ctx, 0.41, 0.52, 0.145, 0.145, cardHi);
  fill(ctx, 0.422, 0.605, 0.11, 0.034, line);
  fill(ctx, 0.05, 0.62, 0.63, 0.33, bg);

  fill(ctx, 0.69, 0.098, 0.008, 0.874, seam);
  fill(ctx, 0.7, 0.098, 0.295, 0.874, bg);

  for (let i = 0; i < 3; i++) {
    fill(ctx, 0.716, 0.27 + i * 0.165, 0.03, 0.05, i === 1 ? seam : attnWash);
    fill(ctx, 0.756, 0.28 + i * 0.165, 0.21, 0.08, card);
  }

  fill(ctx, 0.7, 0.81, 0.26, 0.12, card);
  fill(ctx, 0.885, 0.885, 0.068, 0.036, cardHi);
}

function makeCanvas(width: number, height: number) {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  const ctx = element.getContext("2d");

  if (!ctx) throw new Error("2D canvas is unavailable");

  return { element, ctx };
}

/**
 * Packs a dual-blur radiance atlas into one 256x160 texture: upper half (uv.y 0.5..1.0) holds the
 * satin glossy reflection map; lower half (uv.y 0.0..0.5) holds broad irradiance.
 */
function buildTexture(
  scene: ScreenScene,
  dark: boolean,
  anisotropy: number,
): CanvasTexture {
  const src = makeCanvas(MAP_W, HALF_H);
  paintSource(src.ctx, scene, dark);

  /** INVARIANT: Pad outside the crop rect before blurring so blur kernels never sample transparent black along borders. */
  const padded = makeCanvas(MAP_W + PAD * 2, HALF_H + PAD * 2);
  padded.ctx.fillStyle = dark ? "#2c2f38" : "#f2f1ee";
  padded.ctx.fillRect(0, 0, padded.element.width, padded.element.height);
  padded.ctx.drawImage(src.element, PAD, PAD);

  const atlas = makeCanvas(MAP_W, MAP_H);

  atlas.ctx.save();
  atlas.ctx.beginPath();
  atlas.ctx.rect(0, 0, MAP_W, HALF_H);
  atlas.ctx.clip();
  atlas.ctx.filter = "blur(10px)";
  atlas.ctx.drawImage(
    padded.element,
    PAD,
    PAD,
    MAP_W,
    HALF_H,
    0,
    0,
    MAP_W,
    HALF_H,
  );
  atlas.ctx.restore();

  atlas.ctx.save();
  atlas.ctx.beginPath();
  atlas.ctx.rect(0, HALF_H, MAP_W, HALF_H);
  atlas.ctx.clip();
  atlas.ctx.filter = "blur(24px)";
  atlas.ctx.drawImage(
    padded.element,
    PAD,
    PAD,
    MAP_W,
    HALF_H,
    0,
    HALF_H,
    MAP_W,
    HALF_H,
  );
  atlas.ctx.restore();

  const texture = new CanvasTexture(atlas.element);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.anisotropy = Math.min(4, anisotropy);
  texture.needsUpdate = true;

  return texture;
}

/** Caches and disposes spatial screen-light textures keyed by scene and UI theme. */
export function createScreenLightAtlas(anisotropy: number) {
  const cache = new Map<string, CanvasTexture>();

  const get = (scene: ScreenScene, dark: boolean) => {
    const key = `${scene}:${dark ? "1" : "0"}`;
    let texture = cache.get(key);

    if (!texture) {
      texture = buildTexture(scene, dark, anisotropy);
      cache.set(key, texture);
    }

    return texture;
  };

  const dispose = () => {
    cache.forEach((texture) => texture.dispose());
    cache.clear();
  };

  return { get, dispose };
}
