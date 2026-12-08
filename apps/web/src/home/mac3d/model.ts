import {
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
  ShaderChunk,
  type BufferGeometry,
  type Material,
  type Texture,
} from "three";

import { APPLE_LOGO } from "../../landing/download";
import { MAC } from "./dimensions";
import { fillet, merge, outline, plate, slab, sweep } from "./geometry";
import { KEYS_DEPTH, KEYS_WIDTH, KEYS_Z, layout, type Key } from "./keys";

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
  ear: 26,
  pocket: 4.1,
} as const;

/**
 * The lid's face frame, relative to the hinge axis: its lower edge and the plane of its glass. Closed, the glass
 * rests 0.3 mm above the deck and the lower edge lines up with the base's rear edge; open, the lower edge drops
 * behind the base, as on the real machine.
 */
const LID = { bottom: -HINGE.z, face: HINGE.y - 0.3 } as const;

const WELL_PAD = 2.6;

const WELL_WIDTH = KEYS_WIDTH + WELL_PAD * 2;

const WELL_DEPTH = KEYS_DEPTH + WELL_PAD * 2;

const WELL_Z = KEYS_Z - WELL_PAD;

const KEY_HEIGHT = 0.2;

const PAD = { width: 159, depth: 99, front: 4.8 } as const;

const FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter Variable", "Helvetica Neue", Arial, sans-serif';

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
  const scale = 1024 / WELL_WIDTH;
  const { element, context } = canvas(1024, Math.round(WELL_DEPTH * scale));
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
      text(key.label, 5.3, cx, cy + mm(0.2), "center", 500);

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

    if (key.kind === "touch") return;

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

/** One perforation. Mipmaps average the square lattice into the deck at small sizes. */
function grilleTile(anisotropy: number) {
  const { element, context } = canvas(64, 64);
  const bore = context.createRadialGradient(32, 32, 0, 32, 32, 18);

  bore.addColorStop(0, "#292929");
  bore.addColorStop(0.7, "#393939");
  bore.addColorStop(0.9, "#aaa");
  bore.addColorStop(1, "#fff");
  context.fillStyle = bore;
  context.fillRect(0, 0, 64, 64);

  const texture = new CanvasTexture(element);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = anisotropy;

  return texture;
}

function logo(anisotropy: number): Texture {
  const { element, context } = canvas(256, 256);
  const fit = 256 / 24;

  context.fillStyle = "#000";
  context.fillRect(0, 0, 256, 256);
  context.fillStyle = "#fff";
  context.setTransform(fit, 0, 0, fit, 0, 0);
  context.fill(new Path2D(APPLE_LOGO));

  return textureOf(element, anisotropy);
}

/** A soft-edged footprint for the contact and penumbra layers under the feet. */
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
export function buildMac(anisotropy: number, environment: Texture) {
  const keys = layout();
  const disposables: (BufferGeometry | Material | Texture)[] = [];

  const keep = <T extends BufferGeometry | Material | Texture>(item: T): T => {
    disposables.push(item);

    return item;
  };

  const body = keep(
    new MeshStandardMaterial({
      color: 0x454545,
      metalness: 0.83,
      roughness: 0.39,
    }),
  );

  const pad = keep(
    new MeshStandardMaterial({
      color: 0x393939,
      metalness: 0,
      roughness: 0.38,
    }),
  );

  const { element: tile, context: pen } = canvas(128, 128);
  const pixels = pen.createImageData(128, 128);
  let seed = 12345;

  for (let i = 0; i < pixels.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const shade = seed >>> 24;
    pixels.data.set([shade, shade, shade, 255], i);
  }

  pen.putImageData(pixels, 0, 0);
  const grain = keep(new CanvasTexture(tile));
  grain.wrapS = grain.wrapT = RepeatWrapping;
  grain.anisotropy = anisotropy;

  const studioReflection: MeshStandardMaterial["onBeforeCompile"] = (
    shader,
  ) => {
    shader.vertexShader =
      "varying vec3 vStudioPosition;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvStudioPosition = (modelMatrix * vec4(position, 1.0)).xyz - vec3(0.0, 80.0, 110.0);",
      );
    shader.fragmentShader =
      "varying vec3 vStudioPosition;\n" +
      `vec3 studioDirection(vec3 ray) {
        float along = dot(vStudioPosition, ray);
        float exitDistance = sqrt(max(0.0, along * along + 400.0 * 400.0 - dot(vStudioPosition, vStudioPosition))) - along;
        return normalize(vStudioPosition + ray * exitDistance);
      }\n` +
      shader.fragmentShader.replace(
        "#include <envmap_physical_pars_fragment>",
        ShaderChunk.envmap_physical_pars_fragment.replace(
          "envMapRotation * reflectVec, roughnessToMip",
          "envMapRotation * studioDirection(reflectVec), roughnessToMip",
        ),
      );
  };

  pad.onBeforeCompile = studioReflection;
  pad.customProgramCacheKey = () => "mac-studio";

  const finish: MeshStandardMaterial["onBeforeCompile"] = (
    shader,
    renderer,
  ) => {
    studioReflection(shader, renderer);
    shader.uniforms.metalGrain = { value: grain };
    shader.vertexShader =
      "varying vec3 vMetalPoint;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvMetalPoint = position;",
      );
    shader.fragmentShader =
      "varying vec3 vMetalPoint; uniform sampler2D metalGrain;\n" +
      shader.fragmentShader.replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
       vec2 grainUV = vec2(vMetalPoint.x + vMetalPoint.y * 0.21, vMetalPoint.z + vMetalPoint.y);
       float fleck = texture2D(metalGrain, grainUV / 21.0).r - 0.5;
       roughnessFactor += fleck * 0.16;
       diffuseColor.rgb *= 1.0 + fleck * 0.025;`,
      );
  };

  body.onBeforeCompile = finish;
  body.customProgramCacheKey = () => "mac-finish";

  const deckMetal = keep(body.clone());
  const bores = keep(grilleTile(anisotropy));

  const grilleInner = WELL_WIDTH / 2 + 1;
  const grilleOuter = MAC.width / 2 - 1.5;
  const grilleCenter = (grilleInner + grilleOuter) / 2;
  const grilleHalfWidth = (grilleOuter - grilleInner) / 2;
  deckMetal.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    shader.uniforms.speakerBores = { value: bores };
    shader.fragmentShader =
      "uniform sampler2D speakerBores;\n" +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `vec2 rail = vec2(abs(vMetalPoint.x) - ${grilleCenter.toFixed(2)}, vMetalPoint.z - ${(WELL_Z + WELL_DEPTH / 2).toFixed(2)});
       vec2 edge = abs(rail) - vec2(${(grilleHalfWidth - 0.4).toFixed(2)}, 53.1);
       float border = length(max(edge, 0.0)) + min(max(edge.x, edge.y), 0.0) - 0.4;
       float aa = max(fwidth(border), 0.02);
       float coverage = 1.0 - smoothstep(-aa, aa, border);
       float bore = texture2D(speakerBores, vMetalPoint.xz / 0.93).r;
       outgoingLight *= mix(1.0, bore, coverage);
       #include <opaque_fragment>`,
      );
  };

  deckMetal.customProgramCacheKey = () => "mac-deck";

  const glass = keep(
    new MeshStandardMaterial({
      color: 0x020203,
      metalness: 0,
      roughness: 0.07,
      envMap: environment,
      envMapIntensity: 0.22,
    }),
  );

  const cap = keep(
    new MeshStandardMaterial({
      color: 0x202021,
      metalness: 0,
      roughness: 0.54,
      envMap: environment,
      envMapIntensity: 0.84,
    }),
  );

  cap.onBeforeCompile = studioReflection;
  cap.customProgramCacheKey = () => "mac-studio";

  const well = keep(body.clone());
  well.roughness = 0.54;
  well.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
       vec2 edge = vec2(${(WELL_WIDTH / 2).toFixed(2)} - abs(vMetalPoint.x),
         ${(WELL_DEPTH / 2).toFixed(2)} - abs(vMetalPoint.z - ${(WELL_Z + WELL_DEPTH / 2).toFixed(2)}));
       diffuseColor.rgb *= mix(0.95, 0.62, smoothstep(0.0, 3.5, min(edge.x, edge.y)));`,
    );
  };

  well.customProgramCacheKey = () => "mac-well";

  const plastic = keep(
    new MeshStandardMaterial({
      color: 0x060607,
      metalness: 0,
      roughness: 0.5,
      envMap: environment,
      envMapIntensity: 0.35,
    }),
  );

  const ink = keep(
    new MeshStandardMaterial({ color: 0x040506, roughness: 0.85 }),
  );

  const badge = keep(
    new MeshStandardMaterial({
      color: 0x28282a,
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
      opacity: 0.97,
      depthWrite: false,
      toneMapped: false,
    }),
  );

  const shade = keep(
    new MeshBasicMaterial({
      map: keep(blob(256, 192, 37, 13.5, "rgb(0 0 0 / 0.9)")),
      transparent: true,
      depthWrite: false,
    }),
  );

  const contact = keep(
    new MeshBasicMaterial({
      map: keep(blob(256, 192, 10, 4.5, "rgb(0 0 0 / 0.9)")),
      transparent: true,
      depthWrite: false,
      opacity: 0.88,
    }),
  );

  const rig = new Group();
  const machine = new Group();
  const lid = new Group();

  const mesh = (geometry: BufferGeometry, material: Material, order = 0) => {
    const item = new Mesh(keep(geometry), material);

    item.renderOrder = order;
    item.castShadow =
      material === body ||
      material === deckMetal ||
      material === cap ||
      material === plastic;
    item.receiveShadow =
      item.castShadow || material === pad || material === well;

    return item;
  };

  const halfWidth = MAC.width / 2;
  const halfDepth = MAC.depth / 2;

  const floor = DECK - HINGE.pocket;

  const shell = slab(
    halfWidth,
    halfDepth,
    MAC.corner,
    [...fillet(2.1, MAC.foot, "bottom", 10), ...fillet(0.28, floor, "top", 3)],
    14,
  );

  const inner = halfWidth - HINGE.ear;
  const ear = 1.2;
  const step = 1;
  const rear = -halfDepth;
  const corner = halfWidth - MAC.corner;
  const side = halfDepth - MAC.corner;

  const perimeter = outline(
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
  );

  const thumbCut = (x: number) => {
    const t = Math.min(1, Math.max(0, (39 - Math.abs(x)) / 8));

    return 2.5 * t * t * (3 - 2 * t);
  };

  const front = Array.from({ length: 33 }, (_, i) => {
    const x = 40 - i * 2.5;
    const slope = (thumbCut(x + 0.1) - thumbCut(x - 0.1)) / 0.2;
    const length = Math.hypot(1, slope);

    return {
      cx: x,
      cz: halfDepth - thumbCut(x),
      cos: slope / length,
      sin: 1 / length,
      r: 0,
    };
  });

  const padZ = MAC.depth - PAD.front - PAD.depth / 2;

  const deck = sweep(
    [...perimeter.slice(0, 15), ...front, ...perimeter.slice(15)],
    [{ inset: 0, y: floor, out: 1, up: 0 }, ...fillet(0.55, DECK, "top", 5)],
    [
      {
        x: 0,
        z: WELL_Z + WELL_DEPTH / 2 - halfDepth,
        width: WELL_WIDTH,
        depth: WELL_DEPTH,
        radius: 4,
        drop: 1.6,
      },
      {
        x: 0,
        z: padZ - halfDepth,
        width: PAD.width + 1.55,
        depth: PAD.depth + 1.55,
        radius: 5.75,
        drop: 0.65,
      },
    ],
  );

  shell.translate(0, 0, halfDepth);
  deck.translate(0, 0, halfDepth);
  machine.add(mesh(shell, body), mesh(deck, deckMetal));

  machine.add(
    mesh(
      plate(WELL_WIDTH / 2, WELL_DEPTH / 2, 2.6, 5).translate(
        0,
        DECK - 1.55,
        WELL_Z + WELL_DEPTH / 2,
      ),
      well,
    ),
  );

  const caps = keys.map((key) =>
    slab(
      key.width / 2,
      key.depth / 2,
      2,
      [
        { inset: 0, y: DECK - 1.5, out: 1, up: 0 },
        { inset: 0.2, y: DECK - 0.57, out: 1, up: 0.25 },
        ...fillet(0.65, DECK + KEY_HEIGHT, "top", 2).map((p) => ({
          ...p,
          inset: p.inset + 0.3,
        })),

        { inset: 1.05, y: DECK + KEY_HEIGHT - 0.035, out: -0.065, up: 1 },
        {
          inset: 1.05,
          scale: 0.52,
          y: DECK + KEY_HEIGHT - 0.21,
          out: -0.03,
          up: 1,
        },
        {
          inset: 1.05,
          scale: 0.14,
          y: DECK + KEY_HEIGHT - 0.26,
          out: 0,
          up: 1,
        },
      ],
      3,
      { bottom: false },
    ).translate(key.x, 0, key.z),
  );

  for (const key of keys) {
    if (key.kind === "touch") {
      const radius = key.depth * 0.34;

      const ring = new MeshStandardMaterial({
        color: 0x535355,
        metalness: 0.78,
        roughness: 0.34,
      });

      const y = DECK + KEY_HEIGHT + 0.025;
      machine.add(
        mesh(
          plate(radius, radius, radius - 0.01, 10).translate(key.x, y, key.z),
          keep(ring),
        ),
        mesh(
          plate(radius - 0.28, radius - 0.28, radius - 0.29, 10).translate(
            key.x,
            y + 0.025,
            key.z,
          ),
          plastic,
        ),
      );
    }

    if (key.label === "F" || key.label === "J") {
      caps.push(
        slab(
          1.65,
          0.36,
          0.34,
          fillet(0.26, DECK + KEY_HEIGHT + 0.17, "top", 3),
          4,
          { bottom: false },
        ).translate(key.x, 0, key.z + key.depth * 0.31),
      );
    }
  }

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

  machine.add(
    mesh(
      plate(PAD.width / 2 + 0.78, PAD.depth / 2 + 0.78, 5.75, 6).translate(
        0,
        DECK - 0.64,
        padZ,
      ),
      ink,
    ),
    mesh(
      slab(
        PAD.width / 2,
        PAD.depth / 2,
        5,
        fillet(0.24, DECK - 0.22, "top", 3),
        6,
        { bottom: false },
      ).translate(0, 0, padZ),
      pad,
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

    return geometry;
  };

  const ports = merge([
    port(-1, 20, 17.4, 5),
    port(-1, 42, 9, 3.4),
    port(-1, 57, 9, 3.4),
    port(-1, 75, 3.8, 3.8),
    port(1, 23, 15, 5.2),
    port(1, 45, 9, 3.4),
    port(1, 72, 25, 2.6),
  ]);

  machine.add(mesh(ports, ink, 1));

  const feet = [-1, 1].flatMap((sign) =>
    [16, MAC.depth - 16].map((z) =>
      slab(7.7, 7.7, 7.6, fillet(0.8, 0, "bottom", 4), 6, {
        top: false,
      }).translate(sign * (halfWidth - 17), 0, z),
    ),
  );

  machine.add(mesh(merge(feet), plastic));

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
      lie(
        new PlaneGeometry(MAC.width * 1.074, MAC.depth * 1.1),
        0,
        0.04,
        halfDepth + 1.4,
      ),
      contact,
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

  const rim = 0.64;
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
    shade.opacity = dark ? 0.72 : 0.36;
  };

  const dispose = () => {
    disposables.forEach((item) => {
      item.dispose();
    });
  };

  return { rig, hinge, lid, setDark, dispose };
}
