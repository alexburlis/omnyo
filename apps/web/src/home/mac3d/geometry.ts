import { BufferAttribute, BufferGeometry, ShapeUtils, Vector2 } from "three";

/** One point of a slab's side profile: how far the wall is pulled in, its height, and the wall normal there. */
export type ProfilePoint = {
  inset: number;
  y: number;
  out: number;
  up: number;
  scale?: number;
};

/** One sample of a plan outline: the centre of the corner it belongs to, the wall's outward normal, and the corner's
 * radius, negative where the corner is concave (a notch cut into the shape). */
type Sample = { cx: number; cz: number; cos: number; sin: number; r: number };

export type Outline = readonly Sample[];

/** A corner of a plan outline: centre, radius, and the normal's sweep in degrees (decreasing for a concave corner). */
export type Corner = readonly [
  x: number,
  z: number,
  radius: number,
  from: number,
  to: number,
];

/** Joins corners into a closed plan outline, walked with the outward normal turning anticlockwise overall. */
export function outline(corners: readonly Corner[], arc = 10): Outline {
  const samples: Sample[] = [];

  corners.forEach(([cx, cz, radius, from, to]) => {
    const r = to >= from ? radius : -radius;

    for (let step = 0; step <= arc; step += 1) {
      const angle = ((from + ((to - from) * step) / arc) * Math.PI) / 180;

      samples.push({ cx, cz, cos: Math.cos(angle), sin: Math.sin(angle), r });
    }
  });

  return samples;
}

/** Corner radii in the order the outline visits them: +x+z, -x+z, -x-z, +x-z. */
export type Radii = readonly [number, number, number, number];

export function roundedRect(
  halfWidth: number,
  halfDepth: number,
  radius: number | Radii,
  arc = 10,
): Outline {
  const radii: Radii =
    typeof radius === "number" ? [radius, radius, radius, radius] : radius;

  const signs: readonly [number, number][] = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];

  return outline(
    signs.map(([sx, sz], index) => {
      const r = radii[index] ?? 0;

      return [
        sx * (halfWidth - r),
        sz * (halfDepth - r),
        r,
        index * 90,
        index * 90 + 90,
      ] as const;
    }),
    arc,
  );
}

const at = (sample: Sample, inset: number) => {
  const reach = sample.r - inset;

  return [
    sample.cx + sample.cos * reach,
    sample.cz + sample.sin * reach,
  ] as const;
};

type Ring = readonly (readonly [number, number])[];

function cap(
  ring: Ring,
  up: boolean,
  holes: readonly Ring[] = [],
  convex = false,
) {
  if (convex && holes.length === 0) {
    if (ring.length < 3) return [];

    const [ax, az] = ring[0] ?? [0, 0];
    let turn = 0;

    for (let i = 1; i < ring.length - 1; i += 1) {
      const [bx, bz] = ring[i] ?? [0, 0];
      const [cx, cz] = ring[i + 1] ?? [0, 0];
      turn = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);

      if (Math.abs(turn) > 1e-8) break;
    }

    const forward = turn < 0 === up;
    const out: [number, number, number][] = [];

    for (let i = 1; i < ring.length - 1; i += 1) {
      out.push(forward ? [0, i, i + 1] : [0, i + 1, i]);
    }

    return out;
  }

  const all = [ring, ...holes].flat();

  const triangles = ShapeUtils.triangulateShape(
    ring.map(([x, z]) => new Vector2(x, z)),
    holes.map((hole) => hole.map(([x, z]) => new Vector2(x, z))),
  );

  return triangles.map(([a, b, c]) => {
    const [ax, az] = all[a] ?? [0, 0];
    const [bx, bz] = all[b] ?? [0, 0];
    const [cx, cz] = all[c] ?? [0, 0];
    const turn = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);

    return turn < 0 === up ? [a, b, c] : [a, c, b];
  });
}

/** A quarter-circle fillet for a slab profile, from the horizontal face it starts on to the wall. */
export function fillet(
  radius: number,
  y: number,
  side: "bottom" | "top",
  steps: number,
): ProfilePoint[] {
  const points: ProfilePoint[] = [];

  for (let step = 0; step <= steps; step += 1) {
    const t = (step / steps) * (Math.PI / 2);

    points.push(
      side === "bottom"
        ? {
            inset: radius * (1 - Math.sin(t)),
            y: y + radius * (1 - Math.cos(t)),
            out: Math.sin(t),
            up: -Math.cos(t),
          }
        : {
            inset: radius * (1 - Math.cos(t)),
            y: y - radius + radius * Math.sin(t),
            out: Math.cos(t),
            up: Math.sin(t),
          },
    );
  }

  return points;
}

/**
 * A plan outline swept up a side profile, capped top and bottom: the shape of a MacBook's base, lid and keys.
 * The plan lies in XZ and the profile runs bottom to top along Y.
 */
export function sweep(
  plan: Outline,
  profile: readonly ProfilePoint[],
  pockets: readonly {
    x: number;
    z: number;
    width: number;
    depth: number;
    radius: number;
    drop: number;
  }[] = [],
  options: { bottom?: boolean; top?: boolean; convex?: boolean } = {},
): BufferGeometry {
  const { bottom = true, top = true, convex = false } = options;
  const count = plan.length;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  profile.forEach((point) => {
    const length = Math.hypot(point.out, point.up) || 1;

    plan.forEach((sample) => {
      const [x, z] = at(sample, point.inset);

      positions.push(x * (point.scale ?? 1), point.y, z * (point.scale ?? 1));
      normals.push(
        (sample.cos * point.out) / length,
        point.up / length,
        (sample.sin * point.out) / length,
      );
    });
  });

  for (let row = 0; row < profile.length - 1; row += 1) {
    for (let index = 0; index < count; index += 1) {
      const next = (index + 1) % count;
      const a = row * count + index;
      const b = (row + 1) * count + index;
      const c = row * count + next;
      const d = (row + 1) * count + next;

      indices.push(a, b, c, b, d, c);
    }
  }

  const lid = (point: ProfilePoint, up: boolean) => {
    const start = positions.length / 3;

    const ring = plan.map((sample) => {
      const [x, z] = at(sample, point.inset);

      return [x * (point.scale ?? 1), z * (point.scale ?? 1)] as const;
    });

    const holes = up
      ? pockets.map(({ x, z, width, depth, radius }) =>
          roundedRect(width / 2, depth / 2, radius).map((sample) => {
            const [px, pz] = at(sample, 0);

            return [x + px, z + pz] as const;
          }),
        )
      : [];

    [ring, ...holes].flat().forEach(([x, z]) => {
      positions.push(x, point.y, z);
      normals.push(0, up ? 1 : -1, 0);
    });
    cap(ring, up, holes, convex && holes.length === 0).forEach((triangle) => {
      indices.push(...triangle.map((index) => start + index));
    });
  };

  const first = profile[0];
  const last = profile[profile.length - 1];

  if (first && bottom) lid(first, false);

  if (last && top) {
    lid(last, true);

    for (const pocket of pockets) {
      const rim = roundedRect(
        pocket.width / 2,
        pocket.depth / 2,
        pocket.radius,
      );

      const lip = Math.min(pocket.drop, 0.55);
      const start = positions.length / 3;

      for (let row = 0; row <= 5; row++) {
        const angle = (Math.min(row, 4) * Math.PI) / 8;
        const inset = lip * Math.sin(angle);
        const drop = row === 5 ? pocket.drop : lip * (1 - Math.cos(angle));
        rim.forEach((sample, i) => {
          const [x, z] = at(sample, inset);
          positions.push(x + pocket.x, last.y - drop, z + pocket.z);
          normals.push(
            -sample.cos * Math.sin(angle),
            Math.cos(angle),
            -sample.sin * Math.sin(angle),
          );

          if (row === 5) return;
          const a = start + row * rim.length + i;
          const b = start + row * rim.length + ((i + 1) % rim.length);
          indices.push(a, a + rim.length, b, b, a + rim.length, b + rim.length);
        });
      }
    }
  }

  const geometry = new BufferGeometry();

  geometry.setAttribute(
    "position",
    new BufferAttribute(new Float32Array(positions), 3),
  );
  geometry.setAttribute(
    "normal",
    new BufferAttribute(new Float32Array(normals), 3),
  );
  geometry.setIndex(indices);

  return geometry;
}

/** A rounded rectangle swept up a side profile. */
export const slab = (
  halfWidth: number,
  halfDepth: number,
  radius: number | Radii,
  profile: readonly ProfilePoint[],
  arc = 10,
  options: { bottom?: boolean; top?: boolean; convex?: boolean } = {},
) =>
  sweep(roundedRect(halfWidth, halfDepth, radius, arc), profile, [], {
    convex: true,
    ...options,
  });

/** A flat rounded rectangle facing up, with UVs across its bounds: glass, trackpad and other inlays. */
export function plate(
  halfWidth: number,
  halfDepth: number,
  radius: number | Radii,
  arc = 10,
): BufferGeometry {
  const ring = roundedRect(halfWidth, halfDepth, radius, arc).map((sample) =>
    at(sample, 0),
  );

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];

  ring.forEach(([x, z]) => {
    positions.push(x, 0, z);
    normals.push(0, 1, 0);
    uvs.push(0.5 + x / (2 * halfWidth), 0.5 - z / (2 * halfDepth));
  });

  const geometry = new BufferGeometry();

  geometry.setAttribute(
    "position",
    new BufferAttribute(new Float32Array(positions), 3),
  );
  geometry.setAttribute(
    "normal",
    new BufferAttribute(new Float32Array(normals), 3),
  );
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setIndex(cap(ring, true, [], true).flat());

  return geometry;
}

/** Joins position-and-normal geometries into one, so 78 keys cost a single draw call. */
export function merge(parts: readonly BufferGeometry[]): BufferGeometry {
  let vertices = 0;
  let triangles = 0;

  parts.forEach((part) => {
    vertices += part.getAttribute("position").count;
    triangles += part.getIndex()?.count ?? 0;
  });

  const positions = new Float32Array(vertices * 3);
  const normals = new Float32Array(vertices * 3);
  const indices = new Uint32Array(triangles);
  let vertex = 0;
  let index = 0;

  parts.forEach((part) => {
    const position = part.getAttribute("position");
    const normal = part.getAttribute("normal");
    const source = part.getIndex();

    positions.set(position.array as Float32Array, vertex * 3);
    normals.set(normal.array as Float32Array, vertex * 3);

    if (source) {
      for (let at = 0; at < source.count; at += 1) {
        indices[index + at] = source.getX(at) + vertex;
      }

      index += source.count;
    }

    vertex += position.count;
    part.dispose();
  });

  const geometry = new BufferGeometry();

  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new BufferAttribute(normals, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));

  return geometry;
}
