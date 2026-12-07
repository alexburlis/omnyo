import {
  ACESFilmicToneMapping,
  BackSide,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
} from "three";

import { buildMac, DECK, MAC } from "./model";

const RAD = Math.PI / 180;

/** How far the open lid leans back from upright; the camera looks straight at it, so this is also how far it looks down on the deck. */
const LEAN = 8 * RAD;

const OPEN = Math.PI / 2 + LEAN;

/** A long lens: the front of the base reads only a little wider than the lid, as in a product photograph. */
const DISTANCE = 3200;

/** A ceiling on the drawing buffer, so a very large window does not ask the GPU for a 4K multisampled target. */
const MAX_PIXELS = 6_500_000;

/** The pose the Mac waits in beside the hero copy: turned toward the text and seen a little from above. */
const HERO = {
  open: OPEN + 9 * RAD,
  pitch: 12 * RAD,
  yaw: -25 * RAD,
} as const;

/** The Mac opens into view when the page loads: the lid starts nearly shut and the machine rises as it opens. */
const ENTER = {
  ms: 2200,
  shut: 7 * RAD,
  pitch: 9 * RAD,
  sink: 26,
} as const;

/** While it waits the Mac is never quite still: a slow sway, plus a small turn toward the pointer. */
const DRIFT = { yaw: 1.3 * RAD, pitch: 0.55 * RAD, ms: 9200 } as const;

const LOOK = { yaw: 3.2 * RAD, pitch: 1.8 * RAD, ms: 380 } as const;

type Panel = readonly [
  width: number,
  height: number,
  color: readonly [number, number, number],
  power: number,
  position: readonly [number, number, number],
];

/** The studio the aluminium reflects: a soft box overhead, a cool rim high behind, a strip either side and a front fill. */
const STUDIO: readonly Panel[] = [
  [9, 5, [1, 0.97, 0.93], 6, [0, 6, 1.5]],
  [13, 1.4, [0.86, 0.91, 1], 11, [0, 7, -6]],
  [1, 5, [1, 0.84, 0.7], 8, [-7, 1.6, 1]],
  [1, 5, [0.84, 0.9, 1], 8, [7, 1.6, 1]],
];

/**
 * Lights that differ by finish. What the deck sees behind it is the display, so the display's own light joins the
 * studio; Space Black also needs a stronger front fill than Silver to hold its front edge against a dark page.
 */
const FINISH: { dark: readonly Panel[]; light: readonly Panel[] } = {
  dark: [
    [3.4, 2, [0.82, 0.86, 1], 0.38, [0, 1.1, -3.4]],
    [10, 6, [1, 1, 1], 3.8, [0, 0.2, 8]],
    [8, 2, [1, 0.96, 0.92], 1, [0, -2, 6]],
  ],
  light: [
    [3.4, 2, [1, 1, 1], 2.2, [0, 1.1, -3.4]],
    [10, 6, [1, 1, 1], 2.2, [0, 0.2, 8]],
    [8, 2, [1, 0.96, 0.92], 1.3, [0, -2, 6]],
  ],
};

function studio(renderer: WebGLRenderer, dark: boolean) {
  const scene = new Scene();
  const made: { dispose(): void }[] = [];

  const add = (mesh: Mesh) => {
    made.push(mesh.geometry, mesh.material as MeshBasicMaterial);
    scene.add(mesh);
  };

  add(
    new Mesh(
      new SphereGeometry(40, 24, 12),
      new MeshBasicMaterial({ color: 0x040405, side: BackSide }),
    ),
  );

  [...STUDIO, ...(dark ? FINISH.dark : FINISH.light)].forEach(
    ([width, height, [r, g, b], power, [x, y, z]]) => {
      const mesh = new Mesh(
        new PlaneGeometry(width, height),
        new MeshBasicMaterial({
          color: new Color(r * power, g * power, b * power),
          side: DoubleSide,
        }),
      );

      mesh.position.set(x, y, z);
      mesh.lookAt(0, 0, 0);
      add(mesh);
    },
  );

  const generator = new PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0.035);

  generator.dispose();
  made.forEach((item) => {
    item.dispose();
  });

  return target;
}

/** The CSS matrix that carries a width-by-height box onto four projected corners, clockwise from top left. */
function homography(
  width: number,
  height: number,
  q: readonly number[],
): string | null {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0] = q;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1;

  if (Math.abs(det) < 1e-9) return null;

  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  const a = x1 - x0 + g * x1;
  const b = x3 - x0 + h * x3;
  const d = y1 - y0 + g * y1;
  const e = y3 - y0 + h * y3;

  const values = [
    a / width,
    d / width,
    0,
    g / width,
    b / height,
    e / height,
    0,
    h / height,
    0,
    0,
    1,
    0,
    x0,
    y0,
    0,
    1,
  ];

  return `matrix3d(${values.map((value) => value.toFixed(8)).join(",")})`;
}

const clamp = (t: number) => Math.min(1, Math.max(0, t));

const smooth = (t: number) => t * t * (3 - 2 * t);

const inOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);

/**
 * Renders the MacBook behind its DOM screen and keeps the two registered: the canvas draws the machine,
 * and the lid element is warped onto the projected display so the page's real UI sits in the glass.
 */
export function createMac3D({
  host,
  canvas,
  lid,
}: {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  lid: HTMLElement;
}) {
  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: "high-performance",
  });

  const root = document.documentElement;

  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.setClearColor(0x000000, 0);

  let dark = root.classList.contains("dark");
  let environment = studio(renderer, dark);
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const mac = buildMac(renderer.capabilities.getMaxAnisotropy());
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const narrow = matchMedia("(max-width: 820px)");

  const dress = () => {
    mac.setEnvironment(environment.texture);
    mac.setDark(dark);
  };

  scene.add(mac.rig);
  dress();

  const up = new Vector3(0, Math.cos(LEAN), -Math.sin(LEAN));
  const normal = new Vector3(0, Math.sin(LEAN), Math.cos(LEAN));
  const origin = new Vector3();
  const corner = new Vector3();
  const facing = new Vector3();
  const toward = new Vector3();
  const quad = [0, 0, 0, 0, 0, 0, 0, 0];

  const frame = {
    width: 0,
    height: 0,
    left: 0,
    top: 0,
    lidWidth: 0,
    lidHeight: 0,
  };

  const rig = canvas.parentElement;
  const look = { x: 0, y: 0, toX: 0, toY: 0 };

  let progress = 0;
  let disposed = false;
  let born = 0;
  let entered = false;
  let seen = true;
  let drawnAt = 0;
  let scrolledAt = 0;
  let raf = 0;

  const measure = () => {
    frame.width = canvas.clientWidth;
    frame.height = canvas.clientHeight;
    frame.left = lid.offsetLeft - canvas.offsetLeft;
    frame.top = lid.offsetTop - canvas.offsetTop;
    frame.lidWidth = lid.offsetWidth;
    frame.lidHeight = lid.offsetHeight;

    if (frame.width === 0 || frame.lidWidth === 0) return;

    const scale = frame.lidWidth / MAC.width;
    const x = (frame.width / 2 - (frame.left + frame.lidWidth / 2)) / scale;

    const v =
      MAC.lidHeight / 2 -
      (frame.height / 2 - (frame.top + frame.lidHeight / 2)) / scale;

    mac.hinge.rotation.x = Math.PI / 2 - OPEN;
    mac.rig.rotation.set(0, 0, 0);
    mac.rig.position.set(0, DECK, MAC.depth * 0.45);
    mac.rig.updateMatrixWorld(true);
    mac.lid.localToWorld(origin.set(0, 0, 0));

    const aim = origin.clone().addScaledVector(up, v);

    aim.x += x;
    camera.position.copy(aim).addScaledVector(normal, DISTANCE);
    camera.up.copy(up);
    camera.lookAt(aim);
    camera.fov = (2 * Math.atan(frame.height / (2 * scale * DISTANCE))) / RAD;
    camera.aspect = frame.width / frame.height;
    camera.near = DISTANCE - 800;
    camera.far = DISTANCE + 800;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    renderer.setPixelRatio(
      Math.min(
        window.devicePixelRatio || 1,
        2,
        Math.sqrt(MAX_PIXELS / (frame.width * frame.height)),
      ),
    );
    renderer.setSize(frame.width, frame.height, false);
  };

  const project = (x: number, v: number, index: number) => {
    corner.set(x, v, 0);
    mac.lid.localToWorld(corner).project(camera);
    quad[index * 2] = (corner.x * 0.5 + 0.5) * frame.width - frame.left;
    quad[index * 2 + 1] = (0.5 - corner.y * 0.5) * frame.height - frame.top;
  };

  const isStill = () =>
    reduce.matches || narrow.matches || host.closest(".is-reduced") !== null;

  const wake = (enter: number) => {
    if (!rig) return;

    if (enter >= 1) {
      rig.style.removeProperty("--mac-in");
      rig.style.removeProperty("--mac-on");
    } else {
      rig.style.setProperty("--mac-in", clamp(enter / 0.22).toFixed(3));
      rig.style.setProperty(
        "--mac-on",
        smooth(clamp((enter - 0.46) / 0.4)).toFixed(3),
      );
    }

    if (enter > 0.5) host.dataset.on = "";
  };

  const draw = () => {
    if (disposed || frame.width === 0 || frame.lidWidth === 0) return;

    const now = performance.now();
    const still = isStill();
    const away = still ? 0 : 1 - clamp(progress);

    if (born === 0) {
      born = now;
      entered = still || away < 0.5;
    }

    const enter = entered ? 1 : clamp((now - born) / ENTER.ms);

    if (enter >= 1) entered = true;

    const eased = inOut(enter);
    const follow = 1 - Math.exp(-Math.min(64, now - drawnAt) / LOOK.ms);

    look.x += (look.toX - look.x) * follow;
    look.y += (look.toY - look.y) * follow;
    drawnAt = now;

    const phase = ((now - born) / DRIFT.ms) * Math.PI * 2;
    const alive = away * eased;

    const yaw =
      HERO.yaw * away +
      (Math.sin(phase) * DRIFT.yaw + look.x * LOOK.yaw) * alive;

    const pitch =
      HERO.pitch * away +
      (Math.sin(phase * 0.71 + 1.3) * DRIFT.pitch + look.y * LOOK.pitch) *
        alive +
      ENTER.pitch * (1 - eased);

    const open = OPEN + (HERO.open - OPEN) * away;

    mac.hinge.rotation.x =
      Math.PI / 2 - (ENTER.shut + (open - ENTER.shut) * eased);
    mac.rig.rotation.set(pitch, yaw, 0);
    mac.rig.position.set(0, DECK - ENTER.sink * (1 - eased), MAC.depth * 0.45);
    mac.rig.updateMatrixWorld(true);
    renderer.render(scene, camera);
    wake(enter);

    if (away < 0.0005 && entered) {
      lid.style.transform = "";
      lid.style.opacity = "";

      return;
    }

    const half = MAC.width / 2;

    project(-half, MAC.lidHeight, 0);
    project(half, MAC.lidHeight, 1);
    project(half, 0, 2);
    project(-half, 0, 3);
    corner.set(0, MAC.lidHeight / 2, 0);
    mac.lid.localToWorld(corner);
    toward.copy(camera.position).sub(corner).normalize();
    facing.set(0, 0, 1).transformDirection(mac.lid.matrixWorld);

    const matrix =
      facing.dot(toward) > 0.03
        ? homography(frame.lidWidth, frame.lidHeight, quad)
        : null;

    // INVARIANT: a lid seen from behind is hidden by opacity, because a child that sets its own visibility would show through.
    lid.style.transform = matrix ?? "";
    lid.style.opacity = matrix ? "" : "0";
  };

  /** True while the Mac moves on its own: opening at load, or swaying where it waits in the hero. */
  const moving = () =>
    !entered ||
    (seen && !document.hidden && !isStill() && clamp(progress) < 0.99);

  const tick = () => {
    raf = 0;

    if (disposed) return;

    // INVARIANT: while the page scrolls, read() already draws once a frame; the loop only fills the frames between.
    if (performance.now() - scrolledAt > 80) draw();

    if (moving()) raf = requestAnimationFrame(tick);
  };

  const run = () => {
    if (raf === 0 && !disposed && moving()) raf = requestAnimationFrame(tick);
  };

  const read = () => {
    const value = Number.parseFloat(host.style.getPropertyValue("--mac"));

    if (Number.isFinite(value) && value !== progress) {
      progress = value;
      scrolledAt = performance.now();
    }

    draw();
    run();
  };

  const point = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;

    look.toX = (event.clientX / window.innerWidth) * 2 - 1;
    look.toY = (event.clientY / window.innerHeight) * 2 - 1;
  };

  const shown = new IntersectionObserver(([entry]) => {
    seen = entry?.isIntersecting ?? true;
    run();
  });

  const refit = () => {
    measure();
    draw();
  };

  const styled = new MutationObserver(read);

  const themed = new MutationObserver(() => {
    const next = root.classList.contains("dark");

    if (next === dark) return;
    dark = next;
    environment.dispose();
    environment = studio(renderer, dark);
    dress();
    draw();
  });

  const sized = new ResizeObserver(refit);

  styled.observe(host, { attributes: true, attributeFilter: ["style"] });
  themed.observe(root, { attributes: true, attributeFilter: ["class"] });
  sized.observe(canvas);
  sized.observe(lid);
  shown.observe(canvas);
  reduce.addEventListener("change", draw);
  narrow.addEventListener("change", refit);
  canvas.addEventListener("webglcontextrestored", draw);
  window.addEventListener("pointermove", point, { passive: true });
  document.addEventListener("visibilitychange", run);
  measure();
  read();
  host.dataset.gl = "";

  return () => {
    disposed = true;
    styled.disconnect();
    themed.disconnect();
    sized.disconnect();
    shown.disconnect();
    cancelAnimationFrame(raf);
    reduce.removeEventListener("change", draw);
    narrow.removeEventListener("change", refit);
    canvas.removeEventListener("webglcontextrestored", draw);
    window.removeEventListener("pointermove", point);
    document.removeEventListener("visibilitychange", run);
    delete host.dataset.gl;
    delete host.dataset.on;
    rig?.style.removeProperty("--mac-in");
    rig?.style.removeProperty("--mac-on");
    lid.style.transform = "";
    lid.style.opacity = "";
    mac.dispose();
    environment.dispose();
    renderer.dispose();
  };
}
