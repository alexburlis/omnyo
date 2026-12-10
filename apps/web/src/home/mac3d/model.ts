import {
  CanvasTexture,
  CylinderGeometry,
  DataTexture,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  ShaderChunk,
  Vector3,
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

  const fallbackScreen = keep(
    new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat),
  );

  fallbackScreen.colorSpace = SRGBColorSpace;
  fallbackScreen.needsUpdate = true;

  const screenUniforms = {
    uWalkMix: { value: 0 },
    uScreenOn: { value: 1 },
    uDark: { value: 0 },
    uScreenMix: { value: 1 },
    uScreenA: { value: fallbackScreen as Texture },
    uScreenB: { value: fallbackScreen as Texture },
    uLidOrigin: { value: new Vector3() },
    uLidUp: { value: new Vector3(0, 1, 0) },
    uLidNormal: { value: new Vector3(0, 0, 1) },
    uCamMachPos: { value: new Vector3(0, 200, 1000) },
  };

  const SCREEN_GLSL = `
    uniform float uWalkMix;
    uniform float uScreenOn;
    uniform float uDark;
    uniform float uScreenMix;
    uniform sampler2D uScreenA;
    uniform sampler2D uScreenB;
    uniform vec3 uLidOrigin;
    uniform vec3 uLidUp;
    uniform vec3 uLidNormal;
    uniform vec3 uCamMachPos;
    vec3 sampleScreenAtlas(vec2 uv, float blurMix) {
      float u = clamp(uv.x, 0.015, 0.985);
      float v = clamp(uv.y, 0.0, 1.0);
      float vSharp = mix(0.525, 0.975, v);
      float vBroad = mix(0.025, 0.475, v);
      vec3 colA = mix(texture2D(uScreenA, vec2(u, vSharp)).rgb, texture2D(uScreenA, vec2(u, vBroad)).rgb, blurMix);
      vec3 colB = mix(texture2D(uScreenB, vec2(u, vSharp)).rgb, texture2D(uScreenB, vec2(u, vBroad)).rgb, blurMix);
      return mix(colA, colB, uScreenMix);
    }
    vec3 evalScreenBand(
      float bv,
      float bw,
      float screenWidth,
      float screenBottom,
      float screenHeight,
      vec3 pos,
      vec3 N,
      vec3 V,
      vec3 R,
      float denom,
      float effRough,
      float bevelSharp,
      vec3 F0
    ) {
      vec3 pBand = uLidOrigin + uLidUp * (screenBottom + bv * screenHeight);
      float tRay = clamp(dot(pBand - pos, uLidNormal) / min(denom, -0.05), 2.0, 420.0);
      float tProj = clamp(max(pBand.y - pos.y, 4.0) / max(R.y, 0.25), 2.0, 380.0);
      float rayBlend = smoothstep(-0.04, -0.22, denom);
      float tBand = mix(tProj, tRay, rayBlend);
      float hitX = pos.x + R.x * tBand;
      float bu = clamp((hitX - uLidOrigin.x) / screenWidth + 0.5, 0.015, 0.985);
      vec3 S = pBand + vec3((bu - 0.5) * screenWidth, 0.0, 0.0);
      vec3 Lvec = S - pos;
      float sDist = length(Lvec);
      vec3 L = Lvec / max(sDist, 1.0);
      vec3 H = normalize(L + V);
      float NoH = max(dot(N, H), 0.0);
      float NoL = max(dot(N, L), 0.0);
      float VoH = max(dot(V, H), 0.0);
      float emitCos = max(dot(uLidNormal, -L), 0.0);
      float bandRough = mix(effRough, min(effRough, 0.22), bevelSharp * 0.72);
      float alpha = bandRough * bandRough;
      float a2 = alpha * alpha;
      float dDenom = NoH * NoH * (a2 - 1.0) + 1.0;
      float D = a2 / max(3.14159265 * dDenom * dDenom, 0.001);
      vec3 F = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
      float distFalloff = 1.0 / (1.0 + pow(sDist / 82.0, 2.0));
      float blurMix = clamp(bandRough * 1.15 + sDist / 300.0 + 0.08, 0.20, 0.98);
      vec3 sCol = sampleScreenAtlas(vec2(bu, bv), blurMix);
      float bevelGain = 1.0 + bevelSharp * 0.38;
      return sCol * F * D * NoL * emitCos * distFalloff * (bw * bevelGain);
    }
  `;

  type ScreenLightOptions = {
    specGain: number;
    diffGain: number;
    zDecay: number;
    specRough: string;
    metal: string;
    mirrorGain?: number;
    hingeOcclude?: boolean;
    bevelBoost?: boolean;
    fadeBottom?: boolean;
  };

  const injectScreenLight = (
    shader: {
      uniforms: Record<string, { value: unknown }>;
      vertexShader: string;
      fragmentShader: string;
    },
    {
      specGain,
      diffGain,
      zDecay,
      specRough,
      metal,
      mirrorGain = 0,
      hingeOcclude = false,
      bevelBoost = false,
      fadeBottom = true,
    }: ScreenLightOptions,
  ) => {
    const screenBottom = MAC.lidHeight - MAC.screenTop - MAC.screenHeight;
    Object.assign(shader.uniforms, screenUniforms);
    shader.vertexShader =
      "varying vec3 vMachPos;\nvarying vec3 vMachNormal;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvMachPos = position;\nvMachNormal = normalize(normal);",
      );
    shader.fragmentShader =
      `varying vec3 vMachPos;\nvarying vec3 vMachNormal;\n${SCREEN_GLSL}\n` +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `float lightPower = max(uWalkMix, mix(0.12, 0.22, uDark)) * uScreenOn;
        if (lightPower > 0.001) {
          vec3 N = normalize(vMachNormal);
          vec3 V = normalize(uCamMachPos - vMachPos);
          vec3 R = reflect(-V, N);
          float denom = dot(R, uLidNormal);
          float effRough = clamp(${specRough}, 0.12, 0.88);
          vec3 dndu = dFdx(N);
          vec3 dndv = dFdy(N);
          float variance = clamp(dot(dndu, dndu) + dot(dndv, dndv), 0.0, 0.5);
          float geoRough = sqrt(clamp(effRough * effRough + variance * 0.45, 0.035, 0.92));
          float bevelSharp = ${bevelBoost ? "smoothstep(0.96, 0.52, N.y)" : "0.0"};
          vec3 F0 = mix(vec3(0.042), diffuseColor.rgb, ${metal});
          float themeGain = mix(1.0, 3.25, uDark);

          vec3 specAccum =
            evalScreenBand(0.09, 0.50, ${MAC.screenWidth.toFixed(1)}, ${screenBottom.toFixed(1)}, ${MAC.screenHeight.toFixed(1)}, vMachPos, N, V, R, denom, geoRough, bevelSharp, F0) +
            evalScreenBand(0.36, 0.34, ${MAC.screenWidth.toFixed(1)}, ${screenBottom.toFixed(1)}, ${MAC.screenHeight.toFixed(1)}, vMachPos, N, V, R, denom, geoRough, bevelSharp, F0) +
            evalScreenBand(0.72, 0.16, ${MAC.screenWidth.toFixed(1)}, ${screenBottom.toFixed(1)}, ${MAC.screenHeight.toFixed(1)}, vMachPos, N, V, R, denom, geoRough, bevelSharp, F0);
          vec3 specLight = specAccum * (${specGain.toFixed(3)} * themeGain);

          float diffU = clamp(vMachPos.x / ${MAC.screenWidth.toFixed(1)} + 0.5, 0.04, 0.96);
          vec3 pLow = uLidOrigin + uLidUp * (${(screenBottom + MAC.screenHeight * 0.2).toFixed(1)}) + vec3(vMachPos.x * 0.72, 0.0, 0.0);
          vec3 pHigh = uLidOrigin + uLidUp * (${(screenBottom + MAC.screenHeight * 0.62).toFixed(1)}) + vec3(vMachPos.x * 0.72, 0.0, 0.0);
          vec3 d1 = pLow - vMachPos;
          vec3 d2 = pHigh - vMachPos;
          float r1 = length(d1);
          float r2 = length(d2);
          vec3 L1 = d1 / max(r1, 1.0);
          vec3 L2 = d2 / max(r2, 1.0);
          float w1 = max(dot(N, L1), 0.0) * max(dot(uLidNormal, -L1), 0.0) / (1.0 + pow(r1 / 92.0, 1.8));
          float w2 = max(dot(N, L2), 0.0) * max(dot(uLidNormal, -L2), 0.0) / (1.0 + pow(r2 / 110.0, 1.8));
          vec3 cLow =
            sampleScreenAtlas(vec2(clamp(diffU - 0.13, 0.02, 0.98), 0.20), 0.92) * 0.25 +
            sampleScreenAtlas(vec2(diffU, 0.20), 0.92) * 0.50 +
            sampleScreenAtlas(vec2(clamp(diffU + 0.13, 0.02, 0.98), 0.20), 0.92) * 0.25;
          vec3 cHigh =
            sampleScreenAtlas(vec2(clamp(diffU - 0.13, 0.02, 0.98), 0.62), 0.98) * 0.25 +
            sampleScreenAtlas(vec2(diffU, 0.62), 0.98) * 0.50 +
            sampleScreenAtlas(vec2(clamp(diffU + 0.13, 0.02, 0.98), 0.62), 0.98) * 0.25;
          float dZ = max(vMachPos.z + 18.0, 14.0);
          float spanFactor = (atan(${(MAC.screenWidth / 2).toFixed(1)} - vMachPos.x, dZ) + atan(${(MAC.screenWidth / 2).toFixed(1)} + vMachPos.x, dZ)) / 3.14159265;
          float zDecay = exp(-max(vMachPos.z - 12.0, 0.0) * ${zDecay.toFixed(4)});
          vec3 diffLight = (cLow * w1 * 0.62 + cHigh * w2 * 0.55) * spanFactor * diffuseColor.rgb * (${diffGain.toFixed(3)} * zDecay * themeGain);

          vec3 mirrorLight = vec3(0.0);
          if (${mirrorGain.toFixed(3)} > 0.001) {
            float mU = clamp(vMachPos.x / ${MAC.screenWidth.toFixed(1)} + 0.5, 0.03, 0.97);
            float mV1 = clamp(vMachPos.z / 170.0 + 0.14, 0.14, 0.50);
            float mV2 = clamp(mV1 + 0.22, 0.24, 0.72);
            float mBlur = clamp(geoRough * 1.15 + 0.18, 0.32, 0.94);
            vec3 mCol = mix(sampleScreenAtlas(vec2(mU, mV1), mBlur), sampleScreenAtlas(vec2(mU, mV2), min(mBlur + 0.14, 0.98)), 0.40);
            float mFresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
            vec3 mRefl = mix(F0, vec3(0.42, 0.45, 0.50), 0.28 + 0.48 * mFresnel);
            float mDecay = exp(-max(vMachPos.z - 2.0, 0.0) / 42.0) * max(N.y, 0.0);
            mirrorLight = mCol * mRefl * (mDecay * spanFactor) * (${mirrorGain.toFixed(3)} * themeGain);
          }

          float hingeAO = 1.0;
          if (${hingeOcclude ? "1" : "0"} > 0) {
            float clutchMask = 1.0 - smoothstep(${(MAC.width / 2 - HINGE.ear - 2.0).toFixed(1)}, ${(MAC.width / 2 - HINGE.ear + 2.0).toFixed(1)}, abs(vMachPos.x));
            hingeAO = mix(smoothstep(0.0, 2.8, vMachPos.z), smoothstep(1.2, 7.5, vMachPos.z), clutchMask);
            hingeAO = mix(1.0, 0.22 + 0.78 * hingeAO, uWalkMix);
          }

          outgoingLight += (specLight + diffLight + mirrorLight) * (hingeAO * lightPower);
        }
        #include <opaque_fragment>`,
      );

    if (fadeBottom) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <dithering_fragment>",
        `#include <dithering_fragment>
        float walkFade = 1.0 - uWalkMix * smoothstep(160.0, 226.0, vMachPos.z);
        gl_FragColor *= walkFade;`,
      );
    }
  };

  const injectBottomFade = (shader: {
    uniforms: Record<string, { value: unknown }>;
    vertexShader: string;
    fragmentShader: string;
  }) => {
    shader.uniforms.uWalkMix = screenUniforms.uWalkMix;
    shader.vertexShader =
      "varying vec3 vFadePos;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvFadePos = position;",
      );
    shader.fragmentShader =
      "varying vec3 vFadePos;\nuniform float uWalkMix;\n" +
      shader.fragmentShader.replace(
        "#include <dithering_fragment>",
        `#include <dithering_fragment>
        gl_FragColor *= 1.0 - uWalkMix * smoothstep(160.0, 226.0, vFadePos.z);`,
      );
  };

  const body = keep(
    new MeshStandardMaterial({
      color: 0x454545,
      metalness: 0.83,
      roughness: 0.39,
    }),
  );

  const shellMetal = keep(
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

  pad.onBeforeCompile = (shader, renderer) => {
    studioReflection(shader, renderer);
    injectScreenLight(shader, {
      specGain: 0.32,
      diffGain: 0.03,
      zDecay: 0.015,
      specRough: "0.14",
      metal: "0.0",
      mirrorGain: 0.16,
    });
  };

  pad.customProgramCacheKey = () => "mac-pad-lit";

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

  body.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    shader.uniforms.uWalkMix = screenUniforms.uWalkMix;
    shader.uniforms.uScreenOn = screenUniforms.uScreenOn;
    shader.vertexShader =
      "varying vec3 vLidNormal;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvLidNormal = normalize(normal);",
      );
    shader.fragmentShader =
      "varying vec3 vLidNormal;\nuniform float uWalkMix;\nuniform float uScreenOn;\n" +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `if (uWalkMix > 0.001) {
          float fwY = clamp(fwidth(vMetalPoint.y), 0.35, 2.5);
          float fwX = clamp(fwidth(abs(vMetalPoint.x)), 0.35, 2.5);
          float fwZ = clamp(fwidth(vMetalPoint.z), 0.25, 1.5);
          float topRim = smoothstep(${(MAC.lidHeight - 2.6).toFixed(1)} - fwY, ${MAC.lidHeight.toFixed(1)}, vMetalPoint.y)
            * smoothstep(-1.6 - fwZ, 0.0, vMetalPoint.z)
            * smoothstep(0.12, 0.88, max(vLidNormal.y, 0.0) * 0.85 + max(vLidNormal.z, 0.0) * 0.50);
          float sideRim = smoothstep(${(MAC.width / 2 - 2.4).toFixed(2)} - fwX, ${(MAC.width / 2).toFixed(2)}, abs(vMetalPoint.x))
            * smoothstep(-1.6 - fwZ, 0.0, vMetalPoint.z)
            * smoothstep(14.0, ${(MAC.lidHeight - 4.0).toFixed(1)}, vMetalPoint.y)
            * smoothstep(0.14, 0.86, abs(vLidNormal.x) * 0.72 + max(vLidNormal.z, 0.0) * 0.48);
          outgoingLight += (vec3(0.16, 0.172, 0.192) * topRim + vec3(0.075, 0.082, 0.096) * sideRim) * uWalkMix * (0.35 + 0.65 * uScreenOn);
        }
        #include <opaque_fragment>`,
      );
  };

  body.customProgramCacheKey = () => "mac-lid-body";

  shellMetal.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    injectScreenLight(shader, {
      specGain: 0.56,
      diffGain: 0.36,
      zDecay: 0.013,
      specRough: "roughnessFactor * 0.66",
      metal: "metalnessFactor",
      mirrorGain: 0.68,
      hingeOcclude: true,
      bevelBoost: true,
    });
  };

  shellMetal.customProgramCacheKey = () => "mac-shell-lit";

  const deckMetal = keep(shellMetal.clone());
  const bores = keep(grilleTile(anisotropy));

  const grilleInner = WELL_WIDTH / 2 + 1;
  const grilleOuter = MAC.width / 2 - 1.5;
  const grilleCenter = (grilleInner + grilleOuter) / 2;
  const grilleHalfWidth = (grilleOuter - grilleInner) / 2;
  deckMetal.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    injectScreenLight(shader, {
      specGain: 0.72,
      diffGain: 0.46,
      zDecay: 0.012,
      specRough: "roughnessFactor * 0.62",
      metal: "metalnessFactor",
      mirrorGain: 0.85,
      hingeOcclude: true,
      bevelBoost: true,
    });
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

  deckMetal.customProgramCacheKey = () => "mac-deck-lit";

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

  cap.onBeforeCompile = (shader, renderer) => {
    studioReflection(shader, renderer);
    injectScreenLight(shader, {
      specGain: 0.85,
      diffGain: 0.1,
      zDecay: 0.024,
      specRough: "0.18",
      metal: "0.0",
    });
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        diffuseColor.rgb *= mix(1.0, 0.36, uWalkMix);`,
      )
      .replace(
        "#include <opaque_fragment>",
        `if (uWalkMix > 0.001) {
          vec3 cN = normalize(vMachNormal);
          float bevelU = clamp(vMachPos.x / ${MAC.screenWidth.toFixed(1)} + 0.5, 0.04, 0.96);
          vec3 bevelCol = sampleScreenAtlas(vec2(bevelU, 0.26), 0.65);
          float rearBevel = pow(max(-cN.z, 0.0), 1.5) * smoothstep(${(DECK - 0.35).toFixed(2)}, ${(DECK + KEY_HEIGHT).toFixed(2)}, vMachPos.y);
          float bevelDecay = exp(-max(vMachPos.z - 16.0, 0.0) * 0.028);
          outgoingLight += bevelCol * rearBevel * bevelDecay * (0.22 * mix(1.0, 3.25, uDark) * uWalkMix * uScreenOn);
          float keyAO = 0.14 + 0.86 * smoothstep(${(DECK - 1.4).toFixed(2)}, ${(DECK + KEY_HEIGHT - 0.12).toFixed(2)}, vMachPos.y);
          outgoingLight *= mix(1.0, keyAO, uWalkMix);
        }
        #include <opaque_fragment>`,
      );
  };

  cap.customProgramCacheKey = () => "mac-cap-lit";

  const well = keep(shellMetal.clone());
  well.roughness = 0.54;
  well.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    injectScreenLight(shader, {
      specGain: 0.04,
      diffGain: 0.03,
      zDecay: 0.026,
      specRough: "roughnessFactor * 0.9",
      metal: "metalnessFactor",
    });
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
       vec2 edge = vec2(${(WELL_WIDTH / 2).toFixed(2)} - abs(vMetalPoint.x),
         ${(WELL_DEPTH / 2).toFixed(2)} - abs(vMetalPoint.z - ${(WELL_Z + WELL_DEPTH / 2).toFixed(2)}));
       diffuseColor.rgb *= mix(0.95, 0.62, smoothstep(0.0, 3.5, min(edge.x, edge.y)));
       diffuseColor.rgb *= mix(1.0, 0.28, uWalkMix);`,
    );
  };

  well.customProgramCacheKey = () => "mac-well-lit";

  const plastic = keep(
    new MeshStandardMaterial({
      color: 0x060607,
      metalness: 0,
      roughness: 0.5,
      envMap: environment,
      envMapIntensity: 0.35,
    }),
  );

  plastic.onBeforeCompile = (shader) => {
    injectScreenLight(shader, {
      specGain: 0.1,
      diffGain: 0.04,
      zDecay: 0.016,
      specRough: "roughnessFactor",
      metal: "0.0",
    });
  };

  plastic.customProgramCacheKey = () => "mac-plastic-lit";

  const ink = keep(
    new MeshStandardMaterial({ color: 0x040506, roughness: 0.85 }),
  );

  ink.onBeforeCompile = injectBottomFade;
  ink.customProgramCacheKey = () => "mac-ink-fade";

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

  legend.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, screenUniforms);
    shader.vertexShader =
      "varying vec3 vLegendPos;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvLegendPos = position;",
      );
    shader.fragmentShader =
      `varying vec3 vLegendPos;\n${SCREEN_GLSL}\n` +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `if (uWalkMix > 0.001) {
          float u = clamp(vLegendPos.x / ${MAC.screenWidth.toFixed(1)} + 0.5, 0.04, 0.96);
          vec3 c = mix(sampleScreenAtlas(vec2(u, 0.22), 1.0), sampleScreenAtlas(vec2(u, 0.54), 1.0), 0.45);
          float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
          float lumNorm = mix(lum, min(lum * 4.5, 1.0), uDark);
          float zFalloff = exp(-max(vLegendPos.z - 22.0, 0.0) * 0.026);
          float litAlpha = clamp((0.56 * zFalloff + 0.03) * (0.35 + 0.65 * pow(clamp(lumNorm, 0.0, 1.0), 0.45)) * uScreenOn, 0.0, 0.92);
          float finalGain = mix(1.0, litAlpha, uWalkMix);
          outgoingLight *= mix(vec3(1.0), mix(vec3(0.82, 0.88, 1.0), c / max(lum, 0.08), 0.25), uWalkMix * 0.65);
          diffuseColor.a *= finalGain;
        }
        #include <opaque_fragment>`,
      );
  };

  legend.customProgramCacheKey = () => "mac-legend-lit";

  const floorGlow = keep(
    new MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      depthWrite: false,
    }),
  );

  floorGlow.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, screenUniforms);
    shader.vertexShader =
      "varying vec3 vFloorPos;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvFloorPos = position;",
      );
    shader.fragmentShader =
      `varying vec3 vFloorPos;\n${SCREEN_GLSL}\n` +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `float power = uWalkMix * uScreenOn;
        if (power <= 0.001) discard;
        float halfW = ${(MAC.width / 2).toFixed(2)};
        float outX = max(abs(vFloorPos.x) - (halfW - 4.0), 0.0);
        float zDist = (vFloorPos.z - 92.0) / 104.0;
        float flank = exp(-outX * outX / (92.0 * 92.0)) * exp(-zDist * zDist);
        float edgeStop = smoothstep(-4.0, 32.0, vFloorPos.z) * (1.0 - smoothstep(140.0, 216.0, vFloorPos.z));
        float xOuter = 1.0 - smoothstep(halfW + 90.0, halfW + 178.0, abs(vFloorPos.x));
        float sideU = vFloorPos.x < 0.0 ? 0.14 : 0.86;
        vec3 col = mix(sampleScreenAtlas(vec2(sideU, 0.24), 1.0), sampleScreenAtlas(vec2(sideU, 0.56), 1.0), 0.45);
        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float lumNorm = mix(lum, min(lum * 4.5, 1.0), uDark);
        vec3 coolTint = mix(vec3(0.76, 0.82, 0.92), col / max(lum, 0.08), 0.32);
        float glow = flank * edgeStop * xOuter * (0.48 + 0.52 * lumNorm);
        outgoingLight = coolTint * mix(0.068, 0.062, uDark);
        diffuseColor.a = clamp(glow * power, 0.0, 1.0);
        #include <opaque_fragment>`,
      );
  };

  floorGlow.customProgramCacheKey = () => "mac-floor-glow";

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
      material === shellMetal ||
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
  machine.add(mesh(shell, shellMetal), mesh(deck, deckMetal));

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

      ring.onBeforeCompile = (shader) => {
        injectScreenLight(shader, {
          specGain: 0.12,
          diffGain: 0.04,
          zDecay: 0.014,
          specRough: "roughnessFactor * 0.7",
          metal: "metalnessFactor",
        });
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          diffuseColor.rgb *= mix(1.0, 0.4, uWalkMix);`,
        );
      };

      ring.customProgramCacheKey = () => "mac-ring-lit";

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
        new PlaneGeometry(MAC.width * 2.05, MAC.depth * 1.45),
        0,
        0.01,
        halfDepth,
      ),
      floorGlow,
      -3,
    ),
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
    24,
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
    24,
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

  let heroDark = false;

  const syncShadows = () => {
    const heroFade = 1 - screenUniforms.uWalkMix.value;
    shade.opacity = (heroDark ? 0.72 : 0.36) * heroFade;
    contact.opacity = 0.88 * heroFade;
  };

  const setDark = (dark: boolean) => {
    heroDark = dark;
    screenUniforms.uDark.value = dark ? 1 : 0;
    syncShadows();
  };

  const updateLighting = ({
    walkMix,
    screenOn,
    screenMix,
    screenA,
    screenB,
    lidOrigin,
    lidUp,
    lidNormal,
    camMachPos,
  }: {
    walkMix: number;
    screenOn: number;
    screenMix: number;
    screenA: Texture;
    screenB: Texture;
    lidOrigin: Vector3;
    lidUp: Vector3;
    lidNormal: Vector3;
    camMachPos: Vector3;
  }) => {
    screenUniforms.uWalkMix.value = walkMix;
    screenUniforms.uScreenOn.value = screenOn;
    screenUniforms.uScreenMix.value = screenMix;
    screenUniforms.uScreenA.value = screenA;
    screenUniforms.uScreenB.value = screenB;
    screenUniforms.uLidOrigin.value.copy(lidOrigin);
    screenUniforms.uLidUp.value.copy(lidUp);
    screenUniforms.uLidNormal.value.copy(lidNormal);
    screenUniforms.uCamMachPos.value.copy(camMachPos);
    syncShadows();
  };

  const dispose = () => {
    disposables.forEach((item) => {
      item.dispose();
    });
  };

  return { rig, machine, hinge, lid, setDark, updateLighting, dispose };
}
