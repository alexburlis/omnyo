import {
  AdditiveBlending,
  CanvasTexture,
  CylinderGeometry,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  type BufferGeometry,
  type Material,
  type Texture,
} from "three";

import { APPLE_LOGO } from "../../landing/download";
import { fillet, merge, plate, slab } from "./geometry";
import { KEYS_DEPTH, KEYS_WIDTH, KEYS_Z, layout, type Key } from "./keys";

/** The 14-inch MacBook Pro in millimetres. */
export const MAC = {
  width: 312.6,
  depth: 221.2,
  corner: 10.4,
  foot: 0.9,
  base: 11.2,
  lidHeight: 214,
  lidDepth: 4.1,
  hingeZ: 5.2,
  hingeLift: 0.6,
  screenWidth: 302.5,
  screenHeight: 196.5,
  screenTop: 4.6,
} as const;

/** Height of the deck's top surface above the floor. */
export const DECK = MAC.foot + MAC.base;

const WELL_PAD = 2.2;

const WELL_WIDTH = KEYS_WIDTH + WELL_PAD * 2;

const WELL_DEPTH = KEYS_DEPTH + WELL_PAD * 2;

const WELL_Z = KEYS_Z - WELL_PAD;

const KEY_HEIGHT = 0.8;

const PAD = { width: 131, depth: 81, front: 5 } as const;

const FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter Variable", "Helvetica Neue", Arial, sans-serif';

type Theme = {
  body: number;
  pad: number;
  logo: number;
  glow: number;
  glowAlpha: number;
  legend: number;
  scoop: number;
  scoopAlpha: number;
};

const THEMES: { dark: Theme; light: Theme } = {
  dark: {
    body: 0x303032,
    pad: 0x2b2b2d,
    logo: 0x1c1c1f,
    glow: 0xaab4ee,
    glowAlpha: 0.22,
    legend: 0xd9dce6,
    scoop: 0xffffff,
    scoopAlpha: 0.1,
  },
  light: {
    body: 0xd7d9dd,
    pad: 0xcdcfd4,
    logo: 0xf4f5f7,
    glow: 0xf2f4ff,
    glowAlpha: 0.3,
    legend: 0xf1f2f5,
    scoop: 0x000000,
    scoopAlpha: 0.1,
  },
};

function canvas(width: number, height: number) {
  const element = document.createElement("canvas");

  element.width = width;
  element.height = height;

  const context = element.getContext("2d");

  if (!context) throw new Error("2D canvas is unavailable");

  return { element, context };
}

function textureOf(element: HTMLCanvasElement, anisotropy: number): Texture {
  const texture = new CanvasTexture(element);

  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = anisotropy;

  return texture;
}

const ARROWS: Record<string, readonly [number, number][]> = {
  left: [
    [-1, 0],
    [0.8, -1],
    [0.8, 1],
  ],
  right: [
    [1, 0],
    [-0.8, -1],
    [-0.8, 1],
  ],
  up: [
    [0, -0.9],
    [1, 0.7],
    [-1, 0.7],
  ],
  down: [
    [0, 0.9],
    [1, -0.7],
    [-1, -0.7],
  ],
};

function legends(keys: readonly Key[], anisotropy: number): Texture {
  const scale = 2048 / WELL_WIDTH;
  const { element, context } = canvas(2048, Math.round(WELL_DEPTH * scale));
  const mm = (value: number) => value * scale;

  context.fillStyle = "#fff";
  context.textBaseline = "middle";

  keys.forEach((key) => {
    const cx = mm(key.x + WELL_WIDTH / 2);
    const cy = mm(key.z - WELL_Z);
    const left = cx - mm(key.width / 2);
    const right = cx + mm(key.width / 2);
    const bottom = cy + mm(key.depth / 2);
    const top = cy - mm(key.depth / 2);

    const text = (
      value: string,
      size: number,
      x: number,
      y: number,
      align: CanvasTextAlign,
      weight = 400,
    ) => {
      context.font = `${weight} ${mm(size)}px ${FONT}`;
      context.textAlign = align;
      context.fillText(value, x, y);
    };

    if (key.kind === "letter") {
      text(key.label, 5.6, cx, cy + mm(0.2), "center");

      return;
    }

    if (key.kind === "pair") {
      text(key.label[0] ?? "", 4, cx, cy - mm(3.1), "center");
      text(key.label[1] ?? "", 4, cx, cy + mm(3.3), "center");

      return;
    }

    if (key.kind === "function") {
      text(key.label, 2.2, cx, bottom - mm(3), "center", 500);

      return;
    }

    if (key.kind === "word") {
      const inset = mm(2.3);
      const edge = key.align === "left" ? left + inset : right - inset;

      text(key.label, 2.7, edge, bottom - mm(3.2), key.align, 500);

      if (key.mark) text(key.mark, 3.6, right - inset, top + mm(4), "right");

      return;
    }

    if (key.kind === "arrow") {
      const shape = ARROWS[key.label];

      if (!shape) return;

      context.beginPath();
      shape.forEach(([x, y], index) => {
        const px = cx + mm(x * 1.5);
        const py = cy + mm(y * 1.5);

        if (index === 0) context.moveTo(px, py);
        else context.lineTo(px, py);
      });
      context.closePath();
      context.fill();
    }
  });

  return textureOf(element, anisotropy);
}

function grille(anisotropy: number): Texture {
  const { element, context } = canvas(64, 64);

  context.fillStyle = "#000";

  for (const [x, y] of [
    [16, 16],
    [48, 16],
    [0, 48],
    [32, 48],
    [64, 48],
  ] as const) {
    context.beginPath();
    context.arc(x, y, 9, 0, Math.PI * 2);
    context.fill();
  }

  const texture = textureOf(element, anisotropy);

  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;

  return texture;
}

function logo(anisotropy: number): Texture {
  const { element, context } = canvas(512, 512);
  const fit = 512 / 24;

  context.fillStyle = "#000";
  context.fillRect(0, 0, 512, 512);
  context.fillStyle = "#fff";
  context.setTransform(fit, 0, 0, fit, 0, 0);
  context.fill(new Path2D(APPLE_LOGO));

  return textureOf(element, anisotropy);
}

/** A soft-edged blob: the contact shadow under the base and the light the screen throws on the floor. */
function blob(
  width: number,
  height: number,
  inset: number,
  blur: number,
  color: string,
): Texture {
  const { element, context } = canvas(width, height);
  const far = width * 2;

  context.shadowColor = color;
  context.shadowBlur = blur;
  context.shadowOffsetX = far;
  context.fillStyle = "#000";
  context.beginPath();
  context.roundRect(
    inset - far,
    inset,
    width - inset * 2,
    height - inset * 2,
    inset * 0.6,
  );
  context.fill();

  const texture = textureOf(element, 1);

  texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;

  return texture;
}

function crescent(): Texture {
  const { element, context } = canvas(256, 32);
  const fade = context.createLinearGradient(0, 0, 0, 32);

  fade.addColorStop(0, "#fff");
  fade.addColorStop(1, "#333");
  context.fillStyle = "#000";
  context.fillRect(0, 0, 256, 32);
  context.fillStyle = fade;
  context.beginPath();
  context.ellipse(128, 0, 127, 30, 0, 0, Math.PI);
  context.fill();

  return textureOf(element, 4);
}

function lie<T extends BufferGeometry>(
  geometry: T,
  x: number,
  y: number,
  z: number,
): T {
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(x, y, z);

  return geometry;
}

/** Builds the MacBook: `rig` holds the whole machine standing on its floor, `lid` turns about the hinge. */
export function buildMac(anisotropy: number) {
  const keys = layout();
  const disposables: (BufferGeometry | Material | Texture)[] = [];

  const keep = <T extends BufferGeometry | Material | Texture>(item: T): T => {
    disposables.push(item);

    return item;
  };

  const body = keep(
    new MeshStandardMaterial({ metalness: 1, roughness: 0.44 }),
  );

  const pad = keep(new MeshStandardMaterial({ metalness: 1, roughness: 0.36 }));

  const glass = keep(
    new MeshStandardMaterial({
      color: 0x020203,
      metalness: 0,
      roughness: 0.07,
      envMapIntensity: 0.22,
    }),
  );

  const cap = keep(
    new MeshStandardMaterial({
      color: 0x0b0b0c,
      metalness: 0,
      roughness: 0.56,
      envMapIntensity: 0.7,
    }),
  );

  const well = keep(
    new MeshStandardMaterial({
      color: 0x030304,
      metalness: 0,
      roughness: 0.85,
      envMapIntensity: 0.35,
    }),
  );

  const plastic = keep(
    new MeshStandardMaterial({
      color: 0x060607,
      metalness: 0,
      roughness: 0.5,
      envMapIntensity: 0.35,
    }),
  );

  const ink = keep(new MeshBasicMaterial({ color: 0x030304 }));

  const badge = keep(
    new MeshStandardMaterial({
      metalness: 1,
      roughness: 0.12,
      transparent: true,
      alphaMap: keep(logo(anisotropy)),
      depthWrite: false,
    }),
  );

  const legend = keep(
    new MeshBasicMaterial({
      map: keep(legends(keys, anisotropy)),
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
      toneMapped: false,
    }),
  );

  const holes = keep(grille(anisotropy));

  const perforated = keep(
    new MeshBasicMaterial({
      map: holes,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    }),
  );

  const scoop = keep(
    new MeshBasicMaterial({
      alphaMap: keep(crescent()),
      transparent: true,
      depthWrite: false,
    }),
  );

  const shade = keep(
    new MeshBasicMaterial({
      map: keep(blob(512, 384, 96, 60, "rgb(0 0 0 / 0.92)")),
      transparent: true,
      depthWrite: false,
    }),
  );

  const glow = keep(
    new MeshBasicMaterial({
      map: keep(blob(512, 256, 70, 60, "rgb(255 255 255 / 1)")),
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    }),
  );

  const rig = new Group();
  const machine = new Group();
  const lid = new Group();

  const mesh = (geometry: BufferGeometry, material: Material, order = 0) => {
    const item = new Mesh(keep(geometry), material);

    item.renderOrder = order;

    return item;
  };

  const halfWidth = MAC.width / 2;
  const halfDepth = MAC.depth / 2;

  const shell = slab(
    halfWidth,
    halfDepth,
    MAC.corner,
    [...fillet(3.4, MAC.foot, "bottom", 10), ...fillet(0.8, DECK, "top", 5)],
    14,
  );

  shell.translate(0, 0, halfDepth);
  machine.add(mesh(shell, body));

  machine.add(
    mesh(
      plate(WELL_WIDTH / 2, WELL_DEPTH / 2, 2.6, 5).translate(
        0,
        DECK + 0.03,
        WELL_Z + WELL_DEPTH / 2,
      ),
      well,
    ),
  );

  const caps = keys.map((key) =>
    slab(
      key.width / 2,
      key.depth / 2,
      1.5,
      [
        { inset: 0, y: DECK + 0.03, out: 1, up: 0 },
        ...fillet(0.45, DECK + KEY_HEIGHT, "top", 3),
      ],
      3,
    ).translate(key.x, 0, key.z),
  );

  machine.add(mesh(merge(caps), cap));
  machine.add(
    mesh(
      lie(
        new PlaneGeometry(WELL_WIDTH, WELL_DEPTH),
        0,
        DECK + KEY_HEIGHT + 0.02,
        WELL_Z + WELL_DEPTH / 2,
      ),
      legend,
      2,
    ),
  );

  const padZ = MAC.depth - PAD.front - PAD.depth / 2;

  machine.add(
    mesh(
      plate(PAD.width / 2 + 0.35, PAD.depth / 2 + 0.35, 5.2, 6).translate(
        0,
        DECK + 0.02,
        padZ,
      ),
      ink,
    ),
    mesh(
      plate(PAD.width / 2, PAD.depth / 2, 5, 6).translate(0, DECK + 0.04, padZ),
      pad,
      1,
    ),
  );

  const grilleWidth = 9.4;
  const grilleDepth = 108;
  const grilleX = halfWidth - 4.2 - grilleWidth / 2;

  holes.repeat.set(grilleWidth / 1.5, grilleDepth / 1.5);

  for (const sign of [-1, 1]) {
    machine.add(
      mesh(
        lie(
          new PlaneGeometry(grilleWidth, grilleDepth),
          sign * grilleX,
          DECK + 0.03,
          KEYS_Z + grilleDepth / 2 + 1.5,
        ),
        perforated,
        1,
      ),
    );
  }

  machine.add(
    mesh(
      new PlaneGeometry(74, 2.3).translate(0, DECK - 1.2, MAC.depth + 0.02),
      scoop,
      1,
    ),
  );

  const barrel = new CylinderGeometry(4.6, 4.6, 268, 28);

  barrel.rotateZ(Math.PI / 2);
  barrel.translate(0, DECK - 2.6, MAC.hingeZ - 0.8);
  machine.add(mesh(barrel, plastic));

  const port = (sign: number, z: number, length: number, height: number) => {
    const geometry = plate(height / 2, length / 2, height / 2 - 0.05, 5);

    geometry.rotateZ((-sign * Math.PI) / 2);
    geometry.translate(
      sign * (halfWidth + 0.03),
      MAC.foot + MAC.base / 2 + 0.5,
      z,
    );
    machine.add(mesh(geometry, ink, 1));
  };

  port(-1, 20, 17.4, 5);
  port(-1, 42, 9, 3.4);
  port(-1, 57, 9, 3.4);
  port(-1, 74, 4.2, 4.2);
  port(1, 24, 25, 2.8);
  port(1, 52, 9, 3.4);
  port(1, 72, 15.2, 5.6);

  machine.add(
    mesh(
      lie(
        new PlaneGeometry(MAC.width + 130, MAC.depth + 120),
        0,
        0.02,
        halfDepth + 8,
      ),
      shade,
      -2,
    ),
    mesh(
      lie(new PlaneGeometry(MAC.width * 1.16, 120), 0, 0.04, MAC.depth + 34),
      glow,
      -1,
    ),
  );

  const cover = slab(
    halfWidth,
    MAC.lidHeight / 2,
    MAC.corner,
    [...fillet(1.9, -MAC.lidDepth, "bottom", 6), ...fillet(0.3, 0, "top", 3)],
    14,
  );

  cover.rotateX(Math.PI / 2);
  cover.translate(0, MAC.lidHeight / 2, 0);
  lid.add(mesh(cover, body));

  const pane = plate(
    halfWidth - 0.85,
    MAC.lidHeight / 2 - 0.85,
    MAC.corner - 0.85,
    14,
  );

  pane.rotateX(Math.PI / 2);
  pane.translate(0, MAC.lidHeight / 2, 0.03);
  lid.add(mesh(pane, glass, 1));

  const mark = new PlaneGeometry(38, 38);

  mark.rotateY(Math.PI);
  mark.translate(0, MAC.lidHeight / 2 + 3, -MAC.lidDepth - 0.03);
  lid.add(mesh(mark, badge, 2));

  lid.position.set(0, DECK + MAC.hingeLift, MAC.hingeZ);
  machine.add(lid);
  machine.position.set(0, -DECK, -MAC.depth * 0.45);
  rig.add(machine);

  const setDark = (dark: boolean) => {
    const theme = dark ? THEMES.dark : THEMES.light;

    body.color.setHex(theme.body, SRGBColorSpace);
    pad.color.setHex(theme.pad, SRGBColorSpace);
    badge.color.setHex(theme.logo, SRGBColorSpace);
    legend.color.setHex(theme.legend, SRGBColorSpace);
    scoop.color.setHex(theme.scoop, SRGBColorSpace);
    scoop.opacity = theme.scoopAlpha;
    glow.color.setHex(theme.glow, SRGBColorSpace);
    glow.opacity = theme.glowAlpha;
  };

  const lit = [body, pad, glass, cap, well, plastic, badge];

  const setEnvironment = (texture: Texture) => {
    lit.forEach((material) => {
      material.envMap = texture;
    });
  };

  const dispose = () => {
    disposables.forEach((item) => {
      item.dispose();
    });
  };

  return { rig, lid, setDark, setEnvironment, dispose };
}
