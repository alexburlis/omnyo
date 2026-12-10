/**
 * Procedural 6.3-inch iPhone Pro WebGL2 body and studio glass reflection,
 * ported from Glassy UI (`src/components/keynote/phone.tsx`, `phone-model.tsx`,
 * and `screen-reflection.tsx`) without Three.js overhead.
 */

export const PHONE_BODY = { depth: 8.25, height: 149.6, width: 71.5 } as const;

export const PHONE_ASPECT = PHONE_BODY.width / PHONE_BODY.height;

export const PHONE_DEPTH = PHONE_BODY.depth / PHONE_BODY.width;

export const PHONE_CORNER = 0.165;

export const PHONE_EDGE = 0.011;

export const PHONE_BORDER = 0.023;

/** Pixel margin around `.iphone-frame` so protruding 3D side keys never clip. */
export const IPHONE_GL_PAD = 16;

const FRONT_ROUND = 0.1;

const BACK_ROUND = 0.5;

const ARC_STEPS = 14;

const FRONT_STEPS = 5;

const BACK_STEPS = 9;

export const phoneScreenInset = (width: number) =>
  width * (PHONE_EDGE + PHONE_BORDER);

const BODY_VERTEX = `#version 300 es
in vec2 plan;
in vec2 corner;
in vec2 profile;
uniform vec2 extent;
uniform float radius;
uniform float depth;
uniform float frontRound;
uniform float backRound;
uniform vec3 centre;
uniform mat3 basis;
uniform float lift;
uniform vec3 pose;
uniform vec3 place;
uniform vec2 stage;
uniform float perspective;
out vec3 vNormal;
out vec3 vStage;
out vec3 vSlab;
out vec3 vLocal;
out float vSegment;

vec3 turn(vec3 p) {
  vec2 yaw = vec2(cos(pose.y), sin(pose.y));
  vec2 roll = vec2(cos(pose.z), sin(pose.z));
  vec2 pitch = vec2(cos(pose.x), sin(pose.x));
  p.xz = vec2(p.x * yaw.x + p.z * yaw.y, -p.x * yaw.y + p.z * yaw.x);
  p.xy = vec2(p.x * roll.x - p.y * roll.y, p.x * roll.y + p.y * roll.x);
  p.yz = vec2(p.y * pitch.x - p.z * pitch.y, p.y * pitch.y + p.z * pitch.x);
  return p;
}

void main() {
  float segment = profile.x;
  float a = profile.y * 1.5707963;
  float halfDepth = depth * 0.5;
  float inset;
  float z;
  vec2 facing;

  if (segment < 0.5) {
    inset = frontRound * (sin(a) - 1.0);
    z = -halfDepth + frontRound * (1.0 - cos(a));
    facing = vec2(sin(a), -cos(a));
  } else if (segment < 2.5) {
    inset = backRound * (cos(a) - 1.0);
    z = halfDepth - backRound * (1.0 - sin(a));
    facing = vec2(cos(a), sin(a));
  } else if (segment < 3.5) {
    inset = -frontRound;
    z = -halfDepth;
    facing = vec2(0.0, -1.0);
  } else {
    inset = -backRound;
    z = halfDepth;
    facing = vec2(0.0, 1.0);
  }

  vec3 local = vec3(corner * (extent - radius) + plan * max(radius + inset, 0.0), z);
  vec3 normal = normalize(vec3(plan * facing.x, facing.y));
  vec3 slab = centre + basis * local;
  vec3 point = place + turn(slab * lift);

  vNormal = turn(basis * normal);
  vStage = point;
  vSlab = slab;
  vLocal = local;
  vSegment = segment;

  float w = (perspective - point.z) / perspective;
  gl_Position = vec4(
    (point.x - stage.x * 0.5) * 2.0 / stage.x,
    (stage.y * 0.5 - point.y) * 2.0 / stage.y,
    -point.z / 4000.0 * w,
    w
  );
}`;

const BODY_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vStage;
in vec3 vSlab;
in vec3 vLocal;
in float vSegment;
out vec4 colour;
uniform vec3 eye;
uniform float material;
uniform float silver;
uniform float glassEdge;
uniform vec3 edgeColour;
uniform float sweep;
uniform float fade;
uniform vec2 phone;
uniform float unit;
uniform float bodyDepth;
uniform vec2 extent;

float softbox(vec3 ray, vec3 toward, vec3 up, vec2 spread) {
  toward = normalize(toward);
  vec3 across = normalize(cross(up, toward));
  vec3 vertical = cross(toward, across);
  float facing = dot(ray, toward);
  vec2 p = vec2(dot(ray, across), dot(ray, vertical)) / max(facing, 0.001);
  p /= spread;
  return exp(-0.5 * dot(p, p)) * smoothstep(0.0, 0.25, facing);
}

vec3 studio(vec3 ray, float rough) {
  float widen = 1.0 + rough * 1.2;
  float key = softbox(ray, vec3(0.22, -0.32, 0.92), vec3(0.28, -0.96, 0.0), vec2(0.23, 0.85) * widen);
  float fill = softbox(ray, vec3(-0.5, -0.45, 0.74), vec3(-0.2, -0.98, 0.0), vec2(0.48, 0.65) * widen);
  float rim = softbox(ray, vec3(0.62, -0.18, -0.76), vec3(0.0, -1.0, 0.0), vec2(0.18, 0.9) * widen);
  float ceiling = pow(max(-ray.y, 0.0), 2.0);
  return vec3(0.012, 0.013, 0.016)
    + key * vec3(1.55, 1.5, 1.42)
    + fill * vec3(0.46, 0.52, 0.62)
    + rim * vec3(0.95, 0.96, 1.0)
    + ceiling * vec3(0.1, 0.11, 0.13);
}

vec3 shade(vec3 base, vec3 normal, float rough, float gloss) {
  vec3 view = normalize(eye - vStage);
  float facing = clamp(dot(normal, view), 0.0, 1.0);
  float diffuse = 0.42 + 0.58 * clamp(dot(normal, normalize(vec3(0.12, -0.6, 0.79))) * 0.5 + 0.5, 0.0, 1.0);
  float fresnel = 0.04 + 0.96 * pow(1.0 - facing, 5.0);
  vec3 mirrored = 1.0 - exp(-studio(reflect(-view, normal), rough) * gloss * (0.25 + 0.75 * fresnel));
  return base * diffuse + mirrored * (1.0 - base * 0.6);
}

float box(vec2 p, vec2 centre, vec2 size, float radius) {
  vec2 q = abs(p - centre) - size + radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}

float inside(float d) {
  return clamp(0.5 - d / max(length(fwidth(vLocal.xy)) * 0.75, 0.001), 0.0, 1.0);
}

vec3 soft(vec3 c) {
  vec3 over = max(c - 0.78, 0.0);
  return min(c, 0.78) + over / (1.0 + over * 4.5);
}

void main() {
  vec3 normal = normalize(vNormal);

  if (dot(normal, eye - vStage) < 0.0) discard;

  vec3 metal = mix(vec3(0.05, 0.05, 0.055), vec3(0.85, 0.855, 0.865), silver);
  float gloss = mix(0.62, 1.0, silver);
  vec3 c;
  float alpha = 1.0;

  if (material < 0.5) {
    if (vSegment > 3.5) {
      c = shade(metal, normal, 0.45, 0.9 * gloss);
      alpha = sweep;
    } else if (vSegment > 2.5) {
      c = shade(vec3(0.008, 0.008, 0.01), normal, 0.05, 1.0);
    } else {
      vec3 band = shade(metal, normal, 0.3, gloss);
      band = mix(band, shade(edgeColour, normal, 0.15, 0.8), glassEdge);

      float line = min(abs(vSlab.y + phone.y * 0.39), abs(vSlab.y - phone.y * 0.39));
      band *= 1.0 - 0.3 * (1.0 - smoothstep(0.35, 0.9, line)) * (1.0 - glassEdge);

      if (vSlab.y > phone.y * 0.5 - bodyDepth) {
        float mid = vLocal.z + bodyDepth * 0.125;
        float port = box(vec2(vSlab.x, mid), vec2(0.0), vec2(0.06 * phone.x, 0.12 * bodyDepth), 0.12 * bodyDepth);
        band = mix(band, vec3(0.01), inside(port) * (1.0 - glassEdge));

        for (int i = 0; i < 6; i++) {
          float x = 0.14 * phone.x + float(i) * 0.036 * phone.x;
          float hole = min(length(vec2(vSlab.x - x, mid)), length(vec2(vSlab.x + x, mid))) - 0.06 * bodyDepth;
          band = mix(band, vec3(0.02), inside(hole) * (1.0 - glassEdge));
        }
      }

      c = band;
    }
  } else if (material < 3.5) {
    c = shade(metal, normal, 0.25, gloss);
  } else {
    float edge = box(vLocal.xy, vec2(0.0), extent * 0.86, min(extent.x, extent.y) * 0.86);
    c = mix(shade(metal, normal, 0.25, gloss), shade(vec3(0.02, 0.02, 0.025), normal, 0.06, 1.3), inside(edge));
  }

  alpha *= fade;

  float noise = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  c = clamp(soft(c) + noise / 255.0, 0.0, 1.0);
  colour = vec4(c * alpha, alpha);
}`;

const REFLECT_VERTEX = `#version 300 es
in vec2 corner;
out vec2 uv;
void main() {
  uv = corner;
  gl_Position = vec4(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
}`;

const REFLECT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 colour;
uniform vec2 size;
uniform vec3 eye;
uniform vec3 pose;
uniform float scale;
uniform float depth;
uniform float side;
uniform float strength;

vec3 turn(vec3 p) {
  vec2 yaw = vec2(cos(pose.y), sin(pose.y));
  vec2 roll = vec2(cos(pose.z), sin(pose.z));
  vec2 pitch = vec2(cos(pose.x), sin(pose.x));
  p.xz = vec2(p.x * yaw.x + p.z * yaw.y, -p.x * yaw.y + p.z * yaw.x);
  p.xy = vec2(p.x * roll.x - p.y * roll.y, p.x * roll.y + p.y * roll.x);
  p.yz = vec2(p.y * pitch.x - p.z * pitch.y, p.y * pitch.y + p.z * pitch.x);
  return p;
}

float softbox(vec3 ray, vec3 toward, vec3 up, vec2 spread) {
  toward = normalize(toward);
  vec3 across = normalize(cross(up, toward));
  vec3 vertical = cross(toward, across);
  float facing = dot(ray, toward);
  vec2 p = vec2(dot(ray, across), dot(ray, vertical)) / max(facing, 0.001);
  p /= spread;
  return exp(-0.5 * dot(p, p)) * smoothstep(0.0, 0.25, facing);
}

void main() {
  vec3 point = vec3((uv - 0.5) * size * vec2(side, 1.0), depth * side * 0.5);
  vec3 normal = turn(vec3(0.0, 0.0, side));
  vec3 view = normalize(eye - turn(point * scale));
  float facing = max(dot(normal, view), 0.0);

  if (facing <= 0.0 || strength <= 0.0) {
    colour = vec4(0.0);
    return;
  }

  vec3 ray = reflect(-view, normal);
  float key = softbox(ray, vec3(0.22, -0.32, 0.92), vec3(0.28, -0.96, 0.0), vec2(0.23, 0.85));
  float fill = softbox(ray, vec3(-0.5, -0.45, 0.74), vec3(-0.2, -0.98, 0.0), vec2(0.48, 0.65));
  float ceiling = pow(max(-ray.y, 0.0), 2.0);
  vec3 studio = vec3(0.035, 0.04, 0.05)
    + key * vec3(1.65, 1.58, 1.48)
    + fill * vec3(0.48, 0.54, 0.65)
    + ceiling * vec3(0.18, 0.2, 0.24);

  float fresnel = 0.055 + 0.945 * pow(1.0 - facing, 5.0);
  float alpha = strength * (0.055 + 0.16 * (1.0 - exp(-(fresnel - 0.055) / 0.16)));
  vec3 light = 1.0 - exp(-studio);

  float noise = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  colour = vec4(clamp(light * alpha + noise * alpha / 16.0, 0.0, alpha), alpha);
}`;

type Part = { count: number; first: number };

type Solid = {
  basis?: readonly number[];
  centre: readonly [number, number, number];
  depth: number;
  extent: readonly [number, number];
  frontRound: number;
  backRound: number;
  material: number;
  part: Part;
  radius: number;
};

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

const LEFT_SIDE = [0, 0, 1, 0, 1, 0, 1, 0, 0] as const;

const RIGHT_SIDE = [0, 0, -1, 0, 1, 0, -1, 0, 0] as const;

const KEYS = [
  { from: 0.205, side: LEFT_SIDE, to: 0.258 },
  { from: 0.298, side: LEFT_SIDE, to: 0.375 },
  { from: 0.398, side: LEFT_SIDE, to: 0.475 },
  { from: 0.3, side: RIGHT_SIDE, to: 0.445 },
] as const;

const CAMERA_CONTROL = { from: 0.585, to: 0.69 } as const;

function buildTemplate() {
  const values: number[] = [];

  const contour: Array<{ corner: [number, number]; plan: [number, number] }> =
    [];

  const corners: Array<[number, number, number]> = [
    [1, 1, 0],
    [-1, 1, Math.PI / 2],
    [-1, -1, Math.PI],
    [1, -1, Math.PI * 1.5],
  ];

  for (const [sx, sy, start] of corners) {
    for (let step = 0; step <= ARC_STEPS; step += 1) {
      const angle = start + (step / ARC_STEPS) * (Math.PI / 2);

      contour.push({
        corner: [sx, sy],
        plan: [Math.cos(angle), Math.sin(angle)],
      });
    }
  }

  const vertex = (index: number, segment: number, t: number) => {
    const entry = contour[index % contour.length];

    if (!entry) return;

    values.push(
      entry.plan[0],
      entry.plan[1],
      entry.corner[0],
      entry.corner[1],
      segment,
      t,
    );
  };

  const centre = (segment: number) => values.push(0, 0, 0, 0, segment, 0);

  const cap = (segment: number): Part => {
    const first = values.length / 6;

    for (let index = 0; index < contour.length; index += 1) {
      centre(segment);
      vertex(index, segment, 1);
      vertex(index + 1, segment, 1);
    }

    return { count: values.length / 6 - first, first };
  };

  const back = cap(4);
  const rings: Array<[number, number]> = [];

  for (let step = 0; step <= FRONT_STEPS; step += 1) {
    rings.push([0, step / FRONT_STEPS]);
  }

  for (let step = 0; step <= BACK_STEPS; step += 1) {
    rings.push([2, step / BACK_STEPS]);
  }

  const sideFirst = values.length / 6;

  for (let ring = 0; ring < rings.length - 1; ring += 1) {
    const pair0 = rings[ring];
    const pair1 = rings[ring + 1];

    if (!pair0 || !pair1) continue;

    const [s0, t0] = pair0;
    const [s1, t1] = pair1;

    for (let index = 0; index < contour.length; index += 1) {
      vertex(index, s0, t0);
      vertex(index, s1, t1);
      vertex(index + 1, s0, t0);
      vertex(index + 1, s0, t0);
      vertex(index, s1, t1);
      vertex(index + 1, s1, t1);
    }
  }

  const sides: Part = {
    count: values.length / 6 - sideFirst,
    first: sideFirst,
  };

  const front = cap(3);

  return {
    full: { count: back.count + sides.count + front.count, first: back.first },
    shell: { count: back.count + sides.count, first: back.first },
    values: new Float32Array(values),
  };
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
) {
  const shader = gl.createShader(type);

  if (!shader) return null;

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);

    return null;
  }

  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
) {
  const program = gl.createProgram();
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);

  if (!program || !vertex || !fragment) {
    if (vertex) gl.deleteShader(vertex);

    if (fragment) gl.deleteShader(fragment);

    if (program) gl.deleteProgram(program);

    return null;
  }

  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);

    return null;
  }

  return program;
}

export type IPhoneBodyDraw = {
  height: number;
  pad: number;
  silver: number;
  width: number;
};

export type IPhoneBodyRenderer = {
  draw: (params: IPhoneBodyDraw) => void;
  destroy: () => void;
};

/** Creates the WebGL2 renderer that draws the procedural titanium iPhone body and side keys. */
export function createIPhoneBodyRenderer(
  canvas: HTMLCanvasElement,
): IPhoneBodyRenderer | null {
  const gl = canvas.getContext("webgl2", {
    antialias: true,
    premultipliedAlpha: true,
  });

  if (!gl) return null;

  const program = linkProgram(gl, BODY_VERTEX, BODY_FRAGMENT);

  if (!program) return null;

  gl.useProgram(program);

  const mesh = buildTemplate();
  const buffer = gl.createBuffer();

  if (!buffer) {
    gl.deleteProgram(program);

    return null;
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.values, gl.STATIC_DRAW);

  const bindAttr = (name: string, size: number, offset: number) => {
    const location = gl.getAttribLocation(program, name);

    if (location < 0) return;

    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 24, offset);
  };

  bindAttr("plan", 2, 0);
  bindAttr("corner", 2, 8);
  bindAttr("profile", 2, 16);

  const names = [
    "backRound",
    "basis",
    "bodyDepth",
    "centre",
    "depth",
    "edgeColour",
    "extent",
    "eye",
    "fade",
    "frontRound",
    "glassEdge",
    "lift",
    "material",
    "perspective",
    "phone",
    "place",
    "pose",
    "radius",
    "silver",
    "stage",
    "sweep",
    "unit",
  ] as const;

  // SAFETY: every key in `names` populates one entry in the resulting record.
  const uniforms = Object.fromEntries(
    names.map((name) => [name, gl.getUniformLocation(program, name)]),
  ) as Record<(typeof names)[number], WebGLUniformLocation | null>;

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const drawSolid = (piece: Solid, fade: number) => {
    gl.uniform2f(uniforms.extent, piece.extent[0], piece.extent[1]);
    gl.uniform1f(uniforms.radius, piece.radius);
    gl.uniform1f(uniforms.depth, piece.depth);
    gl.uniform1f(uniforms.frontRound, piece.frontRound);
    gl.uniform1f(uniforms.backRound, piece.backRound);
    gl.uniform3f(uniforms.centre, ...piece.centre);
    gl.uniformMatrix3fv(uniforms.basis, false, piece.basis ?? IDENTITY);
    gl.uniform1f(uniforms.material, piece.material);
    gl.uniform1f(uniforms.fade, fade);

    gl.drawArrays(gl.TRIANGLES, piece.part.first, piece.part.count);
  };

  return {
    draw({ height, pad, silver, width }) {
      if (width <= 0 || height <= 0) return;

      const stageW = width + pad * 2;
      const stageH = height + pad * 2;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const bufferW = Math.round(stageW * ratio);
      const bufferH = Math.round(stageH * ratio);

      if (canvas.width !== bufferW || canvas.height !== bufferH) {
        canvas.width = bufferW;
        canvas.height = bufferH;
      }

      gl.viewport(0, 0, bufferW, bufferH);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const depth = width * PHONE_DEPTH;
      const radius = width * PHONE_CORNER;
      const unit = Math.min(width, height * PHONE_ASPECT);
      const perspective = Math.max(width, height) * 2.2;

      gl.uniform3f(uniforms.place, stageW / 2, stageH / 2, -depth / 2);
      gl.uniform3f(uniforms.eye, stageW / 2, stageH / 2, perspective);
      gl.uniform2f(uniforms.stage, stageW, stageH);
      gl.uniform1f(uniforms.perspective, perspective);
      gl.uniform3f(uniforms.pose, 0, Math.PI, 0);
      gl.uniform1f(uniforms.lift, 1);
      gl.uniform1f(uniforms.silver, silver);
      gl.uniform1f(uniforms.glassEdge, 0);
      gl.uniform3f(uniforms.edgeColour, 0.25, 0.25, 0.28);
      gl.uniform1f(uniforms.sweep, 0);
      gl.uniform2f(uniforms.phone, width, height);
      gl.uniform1f(uniforms.unit, unit);
      gl.uniform1f(uniforms.bodyDepth, depth);

      const frontRound = depth * FRONT_ROUND;
      const backRound = depth * BACK_ROUND;

      drawSolid(
        {
          backRound,
          centre: [0, 0, 0],
          depth,
          extent: [width / 2, height / 2],
          frontRound,
          material: 0,
          part: mesh.full,
          radius,
        },
        1,
      );

      const flatMiddle = (frontRound - backRound) / 2;
      const across = depth * 0.18;

      const drawKey = (
        from: number,
        to: number,
        side: readonly number[],
        stand: number,
        material: number,
      ) => {
        const outward = side === LEFT_SIDE ? 1 : -1;

        drawSolid(
          {
            backRound: stand * 0.5,
            basis: side,
            centre: [
              outward * (width / 2 + stand / 2 - 0.5),
              ((from + to) / 2 - 0.5) * height,
              flatMiddle,
            ],
            depth: stand + 1,
            extent: [across, ((to - from) * height) / 2],
            frontRound: 0,
            material,
            part: mesh.shell,
            radius: across,
          },
          1,
        );
      };

      for (const key of KEYS) {
        drawKey(key.from, key.to, key.side, 0.011 * unit, 3);
      }

      drawKey(
        CAMERA_CONTROL.from,
        CAMERA_CONTROL.to,
        RIGHT_SIDE,
        0.004 * unit,
        4,
      );
    },
    destroy() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}

export type IPhoneReflectionDraw = {
  height: number;
  strength: number;
  width: number;
};

export type IPhoneReflectionRenderer = {
  draw: (params: IPhoneReflectionDraw) => void;
  destroy: () => void;
};

/** Creates the WebGL2 renderer that draws studio Fresnel reflections across the iPhone front glass. */
export function createIPhoneReflectionRenderer(
  canvas: HTMLCanvasElement,
): IPhoneReflectionRenderer | null {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    premultipliedAlpha: true,
  });

  if (!gl) return null;

  const program = linkProgram(gl, REFLECT_VERTEX, REFLECT_FRAGMENT);

  if (!program) return null;

  gl.useProgram(program);

  const buffer = gl.createBuffer();

  if (!buffer) {
    gl.deleteProgram(program);

    return null;
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    gl.STATIC_DRAW,
  );

  const corner = gl.getAttribLocation(program, "corner");

  if (corner >= 0) {
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  }

  gl.viewport(0, 0, canvas.width, canvas.height);

  const uniforms = {
    depth: gl.getUniformLocation(program, "depth"),
    eye: gl.getUniformLocation(program, "eye"),
    pose: gl.getUniformLocation(program, "pose"),
    scale: gl.getUniformLocation(program, "scale"),
    side: gl.getUniformLocation(program, "side"),
    size: gl.getUniformLocation(program, "size"),
    strength: gl.getUniformLocation(program, "strength"),
  };

  return {
    draw({ height, strength, width }) {
      if (width <= 0 || height <= 0) return;

      const edge = width * PHONE_EDGE;
      const depth = width * PHONE_DEPTH;
      const perspective = Math.max(width, height) * 2.2;

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uniforms.size, width - edge * 2, height - edge * 2);
      gl.uniform3f(uniforms.eye, 0, 0, perspective);
      gl.uniform3f(uniforms.pose, 0, Math.PI, 0);
      gl.uniform1f(uniforms.depth, depth);
      gl.uniform1f(uniforms.scale, 1);
      gl.uniform1f(uniforms.side, -1);
      gl.uniform1f(uniforms.strength, strength);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    destroy() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}
