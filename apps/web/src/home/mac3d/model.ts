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
import { fillet, merge, outline, plate, slab, sweep } from "./geometry";
import { KEYS_DEPTH, KEYS_WIDTH, KEYS_Z, layout, type Key } from "./keys";

/**
 * The 14-inch MacBook Pro in millimetres. The corner radius was measured off photographs of the machine; the lid's
 * hinge-side corners are tighter, and sit below the deck when the lid is open.
 */
export const MAC = {
  width: 312.6,
  depth: 221.2,
  corner: 6.6,
  foot: 0.9,
  base: 11.2,
  lidHeight: 214,
  lidDepth: 4.1,
  lidFoot: 2,
  screenWidth: 302.5,
  screenHeight: 196.5,
  screenTop: 4.6,
} as const;

/** Height of the deck's top surface above the floor. */
export const DECK = MAC.foot + MAC.base;

/**
 * The display hinge: a dark barrel in a pocket cut into the back of the deck, between two raised ears that hide the
 * lid's lower corners. `y` is below the deck surface and `z` in from the rear edge; `ear` is each ear's width, and the
 * pocket reaches `pocket` forward and down.
 */
export const HINGE = {
  y: -2.2,
  z: 2.4,
  radius: 2.3,
  ear: 32,
  pocket: 5.6,
} as const;

/**
 * The lid's face frame, relative to the hinge axis: its lower edge and the plane of its glass. Closed, the glass
 * rests 0.3 mm above the deck and the lower edge lines up with the base's rear edge; open, the lower edge drops
 * behind the base, as on the real machine.
 */
const LID = { bottom: -HINGE.z, face: HINGE.y - 0.3 } as const;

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

type Pen = CanvasRenderingContext2D;

const speaker = (pen: Pen) => {
  pen.beginPath();
  pen.moveTo(-1.5, -0.5);
  pen.lineTo(-0.7, -0.5);
  pen.lineTo(0.3, -1.3);
  pen.lineTo(0.3, 1.3);
  pen.lineTo(-0.7, 0.5);
  pen.lineTo(-1.5, 0.5);
  pen.closePath();
  pen.stroke();
};

const waves = (pen: Pen, count: number) => {
  for (let wave = 1; wave <= count; wave += 1) {
    pen.beginPath();
    pen.arc(0.3, 0, 0.55 * wave, -0.9, 0.9);
    pen.stroke();
  }
};

const sun = (pen: Pen, size: number) => {
  pen.beginPath();
  pen.arc(0, 0, 0.55 * size, 0, Math.PI * 2);
  pen.stroke();

  for (let ray = 0; ray < 8; ray += 1) {
    const angle = (ray / 8) * Math.PI * 2;

    pen.beginPath();
    pen.moveTo(Math.cos(angle) * size, Math.sin(angle) * size);
    pen.lineTo(Math.cos(angle) * size * 1.45, Math.sin(angle) * size * 1.45);
    pen.stroke();
  }
};

const triangle = (pen: Pen, x: number, flip: number) => {
  pen.beginPath();
  pen.moveTo(x - 0.55 * flip, -0.7);
  pen.lineTo(x + 0.55 * flip, 0);
  pen.lineTo(x - 0.55 * flip, 0.7);
  pen.closePath();
  pen.fill();
};

/** The icons printed above F1 to F12, drawn in a unit of about a millimetre around the icon's centre. */
const FUNCTION_ICONS: readonly ((pen: Pen) => void)[] = [
  (pen) => sun(pen, 0.75),
  (pen) => sun(pen, 1),
  (pen) => {
    pen.strokeRect(-1.6, -1.1, 1.3, 0.9);
    pen.strokeRect(0.3, -1.1, 1.3, 0.9);
    pen.strokeRect(-1.6, 0.25, 3.2, 0.9);
  },
  (pen) => {
    pen.beginPath();
    pen.arc(-0.25, -0.25, 0.85, 0, Math.PI * 2);
    pen.moveTo(0.35, 0.35);
    pen.lineTo(1.2, 1.2);
    pen.stroke();
  },
  (pen) => {
    pen.beginPath();
    pen.roundRect(-0.45, -1.4, 0.9, 1.8, 0.45);
    pen.moveTo(-0.95, -0.2);
    pen.arc(0, -0.2, 0.95, Math.PI, 0, true);
    pen.moveTo(0, 0.75);
    pen.lineTo(0, 1.35);
    pen.stroke();
  },
  (pen) => {
    pen.beginPath();
    pen.arc(0, 0, 1.1, 0.55, Math.PI * 2 - 0.55);
    pen.arc(0.75, -0.35, 0.95, Math.PI * 1.3, Math.PI * 0.75, true);
    pen.closePath();
    pen.stroke();
  },
  (pen) => {
    triangle(pen, -0.5, -1);
    triangle(pen, 0.6, -1);
  },
  (pen) => {
    triangle(pen, -0.7, 1);
    pen.fillRect(0.35, -0.7, 0.3, 1.4);
    pen.fillRect(0.95, -0.7, 0.3, 1.4);
  },
  (pen) => {
    triangle(pen, -0.6, 1);
    triangle(pen, 0.5, 1);
  },
  (pen) => speaker(pen),
  (pen) => {
    speaker(pen);
    waves(pen, 1);
  },
  (pen) => {
    speaker(pen);
    waves(pen, 3);
  },
];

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
      const icon = FUNCTION_ICONS[Number(key.label.slice(1)) - 1];

      text(key.label, 2.2, cx, bottom - mm(3), "center", 500);

      if (icon) {
        context.save();
        context.translate(cx, cy - mm(1.6));
        context.scale(mm(1.05), mm(1.05));
        context.lineWidth = 0.32;
        context.strokeStyle = "#fff";
        context.lineCap = "round";
        context.lineJoin = "round";
        icon(context);
        context.restore();
      }

      return;
    }

    if (key.kind === "touch") {
      context.save();
      context.globalAlpha = 0.32;
      context.strokeStyle = "#fff";
      context.lineWidth = mm(0.35);
      context.beginPath();
      context.arc(cx, cy, mm(key.depth * 0.34), 0, Math.PI * 2);
      context.stroke();
      context.restore();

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

/**
 * Builds the MacBook: `rig` holds the whole machine standing on its floor, `hinge` turns the lid, and `lid` is the
 * lid's face frame (x across, y up from its lower edge, z out of the glass).
 */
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

  const floor = DECK - HINGE.pocket;

  const shell = slab(
    halfWidth,
    halfDepth,
    MAC.corner,
    [
      ...fillet(3.4, MAC.foot, "bottom", 10),
      { inset: 0, y: floor, out: 1, up: 0 },
    ],
    14,
  );

  const inner = halfWidth - HINGE.ear;
  const ear = 1.2;
  const step = 1;
  const rear = -halfDepth;
  const corner = halfWidth - MAC.corner;
  const side = halfDepth - MAC.corner;

  const deck = sweep(
    outline(
      [
        [corner, side, MAC.corner, 0, 90],
        [-corner, side, MAC.corner, 90, 180],
        [-corner, -side, MAC.corner, 180, 270],
        [-inner - ear, rear + ear, ear, 270, 360],
        [-inner + step, rear + HINGE.pocket - step, step, 360, 270],
        [inner - step, rear + HINGE.pocket - step, step, 270, 180],
        [inner + ear, rear + ear, ear, 180, 270],
        [corner, -side, MAC.corner, 270, 360],
      ],
      14,
    ),
    [{ inset: 0, y: floor, out: 1, up: 0 }, ...fillet(0.8, DECK, "top", 5)],
  );

  shell.translate(0, 0, halfDepth);
  deck.translate(0, 0, halfDepth);
  machine.add(mesh(shell, body), mesh(deck, body));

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

  const barrel = new CylinderGeometry(
    HINGE.radius,
    HINGE.radius,
    inner * 2 - 0.6,
    32,
  );

  barrel.rotateZ(Math.PI / 2);
  barrel.translate(0, DECK + HINGE.y, HINGE.z);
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
  port(1, 22, 15.2, 5.6);
  port(1, 44, 9, 3.4);
  port(1, 72, 25, 2.8);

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
    [MAC.lidFoot, MAC.lidFoot, MAC.corner, MAC.corner],
    [...fillet(1.9, -MAC.lidDepth, "bottom", 6), ...fillet(0.3, 0, "top", 3)],
    14,
  );

  cover.rotateX(Math.PI / 2);
  cover.translate(0, MAC.lidHeight / 2, 0);
  lid.add(mesh(cover, body));

  const rim = 0.85;
  const foot = MAC.lidFoot - rim;
  const top = MAC.corner - rim;

  const pane = plate(
    halfWidth - rim,
    MAC.lidHeight / 2 - rim,
    [foot, foot, top, top],
    14,
  );

  pane.rotateX(Math.PI / 2);
  pane.translate(0, MAC.lidHeight / 2, 0.03);
  lid.add(mesh(pane, glass, 1));

  const mark = new PlaneGeometry(38, 38);

  mark.rotateY(Math.PI);
  mark.translate(0, MAC.lidHeight / 2 + 3, -MAC.lidDepth - 0.03);
  lid.add(mesh(mark, badge, 2));

  const hinge = new Group();

  lid.position.set(0, LID.bottom, LID.face);
  hinge.position.set(0, DECK + HINGE.y, HINGE.z);
  hinge.add(lid);
  machine.add(hinge);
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

  return { rig, hinge, lid, setDark, setEnvironment, dispose };
}
