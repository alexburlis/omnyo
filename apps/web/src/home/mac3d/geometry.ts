import { BufferAttribute, BufferGeometry } from "three";

/** One point of a slab's side profile: how far the wall is pulled in, its height, and the wall normal there. */
export type ProfilePoint = {
  inset: number;
  y: number;
  out: number;
  up: number;
};

type Ring = { cx: number; cz: number; cos: number; sin: number }[];

function ring(
  halfWidth: number,
  halfDepth: number,
  radius: number,
  arc: number,
): Ring {
  const corners: [number, number][] = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];

  const samples: Ring = [];

  corners.forEach(([sx, sz], corner) => {
    for (let step = 0; step <= arc; step += 1) {
      const angle = (corner + step / arc) * (Math.PI / 2);

      samples.push({
        cx: sx * (halfWidth - radius),
        cz: sz * (halfDepth - radius),
        cos: Math.cos(angle),
        sin: Math.sin(angle),
      });
    }
  });

  return samples;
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
 * A rounded rectangle swept up a side profile, capped top and bottom: the shape of a MacBook's base, lid and keys.
 * The plan lies in XZ and the profile runs bottom to top along Y.
 */
export function slab(
  halfWidth: number,
  halfDepth: number,
  radius: number,
  profile: readonly ProfilePoint[],
  arc = 10,
): BufferGeometry {
  const samples = ring(halfWidth, halfDepth, radius, arc);
  const count = samples.length;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  profile.forEach((point) => {
    const reach = radius - point.inset;
    const length = Math.hypot(point.out, point.up) || 1;

    samples.forEach((sample) => {
      positions.push(
        sample.cx + sample.cos * reach,
        point.y,
        sample.cz + sample.sin * reach,
      );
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

  const cap = (point: ProfilePoint, up: 1 | -1) => {
    const reach = radius - point.inset;
    const center = positions.length / 3;

    positions.push(0, point.y, 0);
    normals.push(0, up, 0);
    samples.forEach((sample) => {
      positions.push(
        sample.cx + sample.cos * reach,
        point.y,
        sample.cz + sample.sin * reach,
      );
      normals.push(0, up, 0);
    });

    for (let index = 0; index < count; index += 1) {
      const here = center + 1 + index;
      const next = center + 1 + ((index + 1) % count);

      if (up === 1) indices.push(center, next, here);
      else indices.push(center, here, next);
    }
  };

  const first = profile[0];
  const last = profile[profile.length - 1];

  if (first) cap(first, -1);

  if (last) cap(last, 1);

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

/** A flat rounded rectangle facing up, with UVs across its bounds: glass, trackpad and other inlays. */
export function plate(
  halfWidth: number,
  halfDepth: number,
  radius: number,
  arc = 10,
): BufferGeometry {
  const samples = ring(halfWidth, halfDepth, radius, arc);
  const positions: number[] = [0, 0, 0];
  const normals: number[] = [0, 1, 0];
  const uvs: number[] = [0.5, 0.5];
  const indices: number[] = [];

  samples.forEach((sample) => {
    const x = sample.cx + sample.cos * radius;
    const z = sample.cz + sample.sin * radius;

    positions.push(x, 0, z);
    normals.push(0, 1, 0);
    uvs.push(0.5 + x / (2 * halfWidth), 0.5 - z / (2 * halfDepth));
  });

  for (let index = 0; index < samples.length; index += 1) {
    indices.push(0, 1 + ((index + 1) % samples.length), 1 + index);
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
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setIndex(indices);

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
