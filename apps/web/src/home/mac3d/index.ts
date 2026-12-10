import {
  ACESFilmicToneMapping,
  BackSide,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  DirectionalLight,
  PointLight,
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

import { MAC } from "./dimensions";
import { buildMac, DECK } from "./model";
import { createScreenLightAtlas, type ScreenScene } from "./screen-light";

export type { ScreenScene };

const RAD = Math.PI / 180;

/** How far the open lid leans back from upright; the camera looks straight at it, so this is also how far it looks down on the deck. */
const LEAN = 8 * RAD;

const OPEN = Math.PI / 2 + LEAN;

/** A long lens: the front of the base reads only a little wider than the lid, as in a product photograph. */
const DISTANCE = 1100;

/** A ceiling on the drawing buffer so MSAA keeps crisp edges at native Retina density on desktop displays. */
const MAX_PIXELS = 10_000_000;

/** The pose the Mac waits in beside the hero copy: turned toward the text and seen a little from above. */
const HERO = {
  open: OPEN + 8 * RAD,
  pitch: 20 * RAD,
  yaw: -15 * RAD,
} as const;

/** The Mac opens into view when the page loads: the lid starts nearly shut and the machine rises as it opens. */
const ENTER = {
  ms: 2200,
  shut: 7 * RAD,
  pitch: 9 * RAD,
  sink: 26,
} as const;

/** The overhead dark-studio pose matching the walkthrough section; slowly opens further after landing. */
const WALK = {
  open: 124 * RAD,
  openSettled: 135 * RAD,
  settleMs: 1600,
  pitch: 68 * RAD,
  y: -18,
  z: 24,
  scale: 0.73,
} as const;

const LOOK = { yaw: 3.2 * RAD, pitch: 1.8 * RAD, ms: 380 } as const;

const SCENE_MIX_MS = 340;

type Panel = readonly [
  width: number,
  height: number,
  color: readonly [number, number, number],
  power: number,
  position: readonly [number, number, number],
];

/** Large photographic sources shape the metal; the unlit gaps act as black flags along the edges. */
const STUDIO: readonly Panel[] = [
  [10, 6, [1, 0.965, 0.92], 4.7, [-4, 6, -4]],
  [8, 2.6, [0.98, 0.985, 1], 4.3, [5, 3, -5]],
  [1.2, 7, [1, 0.98, 0.94], 5.8, [-6, 1, 2]],
  [2, 5, [1, 0.93, 0.87], 2.8, [7, 2, 3]],
  [9, 1.4, [1, 0.97, 0.94], 3.1, [-1, -0.8, 6]],
];

function studio(renderer: WebGLRenderer) {
  const scene = new Scene();
  const made: { dispose(): void }[] = [];

  const add = (mesh: Mesh) => {
    made.push(mesh.geometry, mesh.material as MeshBasicMaterial);
    scene.add(mesh);
  };

  const room = new SphereGeometry(40, 24, 12);
  const positions = room.getAttribute("position");
  const ambient = [];

  for (let i = 0; i < positions.count; i++) {
    const height = positions.getY(i) / 40;
    const sky = Math.max(0, height);
    const floor = Math.max(0, -height);
    const luminance = 0.105 + sky * 0.15 - floor * 0.083;
    ambient.push(luminance * 1.025, luminance, luminance * 0.98);
  }

  room.setAttribute("color", new Float32BufferAttribute(ambient, 3));
  add(
    new Mesh(
      room,
      new MeshBasicMaterial({ vertexColors: true, side: BackSide }),
    ),
  );

  STUDIO.forEach(([width, height, [r, g, b], power, [x, y, z]]) => {
    const panel = new PlaneGeometry(width, height, 8, 8);
    const uv = panel.getAttribute("uv");
    const radiance = [];

    for (let i = 0; i < uv.count; i++) {
      const u = 2 * uv.getX(i) - 1;
      const v = 2 * uv.getY(i) - 1;
      const gain = 0.16 + 0.84 * (1 - u * u) * (1 - v * v);
      radiance.push(gain, gain, gain);
    }

    panel.setAttribute("color", new Float32BufferAttribute(radiance, 3));

    const mesh = new Mesh(
      panel,
      new MeshBasicMaterial({
        color: new Color(r * power, g * power, b * power),
        vertexColors: true,
        side: DoubleSide,
      }),
    );

    mesh.position.set(x, y, z);
    mesh.lookAt(0, 0, 0);
    add(mesh);
  });

  const generator = new PMREMGenerator(renderer);
  const target = generator.fromScene(scene);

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
  scene: initialScene = "import",
}: {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  lid: HTMLElement;
  scene?: ScreenScene;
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
  const environment = studio(renderer);

  const screenLights = createScreenLightAtlas(
    renderer.capabilities.getMaxAnisotropy(),
  );

  const scene = new Scene();
  const camera = new PerspectiveCamera();

  const mac = buildMac(
    renderer.capabilities.getMaxAnisotropy(),
    environment.texture,
  );

  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const narrow = matchMedia("(max-width: 820px)");

  scene.environment = environment.texture;
  const key = new DirectionalLight(0xfff7ef, 1.25);
  key.position.set(-190, 320, 140);
  key.castShadow = true;
  Object.assign(key.shadow.camera, {
    left: -220,
    right: 220,
    top: 235,
    bottom: -160,
    near: 5,
    far: 780,
  });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.normalBias = 0.08;
  key.shadow.bias = -0.00012;
  key.shadow.radius = 3;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;

  let shadowAngle = NaN;
  mac.rig.add(key, key.target);

  const rim = new DirectionalLight(0xdce6f5, 0);
  rim.position.set(0, 180, -360);
  rim.target.position.set(0, 160, -10);
  mac.machine.add(rim, rim.target);

  const displayLight = new PointLight(0xf3f5fa);
  displayLight.position.set(0, MAC.screenHeight * 0.52, 18);
  mac.lid.add(displayLight);
  scene.add(mac.rig);

  let needsRender = true;
  let curScene: ScreenScene = initialScene;
  let prevScene: ScreenScene = initialScene;
  let sceneMix = 1;
  let sceneMixedAt = 0;
  let texA = screenLights.get(initialScene, dark);
  let texB = texA;

  const dress = () => {
    texA = screenLights.get(prevScene, dark);
    texB = screenLights.get(curScene, dark);
    mac.setDark(dark);
    needsRender = true;
  };

  dress();

  const up = new Vector3(0, Math.cos(LEAN), -Math.sin(LEAN));
  const normal = new Vector3(0, Math.sin(LEAN), Math.cos(LEAN));
  const origin = new Vector3();
  const corner = new Vector3();
  const facing = new Vector3();
  const toward = new Vector3();
  const lidOrigin = new Vector3();
  const lidUp = new Vector3();
  const lidNormal = new Vector3();
  const camMachPos = new Vector3();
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
  const glass = lid.querySelector<HTMLElement>(".mac-glass");
  const look = { x: 0, y: 0, toX: 0, toY: 0 };

  let progress = 0;
  let walkSettle = 0;
  let walkSettleAt = 0;
  let disposed = false;
  let born = 0;
  let entered = false;
  let seen = true;
  let drawnAt = 0;
  let raf = 0;
  let lastAway = NaN;
  let lastLookX = NaN;
  let lastLookY = NaN;
  let lastLidTransform = "";
  let lastLidOpacity = "";
  let lastGlassAngle = "";
  let lastMacIn = "";
  let lastMacOn = "";

  const setLid = (transform: string, opacity: string) => {
    if (transform !== lastLidTransform) {
      lastLidTransform = transform;
      lid.style.transform = transform;
    }

    if (opacity !== lastLidOpacity) {
      lastLidOpacity = opacity;
      lid.style.opacity = opacity;
    }
  };

  const setGlass = (angle: string) => {
    if (!glass || angle === lastGlassAngle) return;

    lastGlassAngle = angle;

    if (angle) glass.style.setProperty("--glass-angle", angle);
    else glass.style.removeProperty("--glass-angle");
  };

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
    mac.rig.scale.setScalar(1);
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

    const ratio = Math.min(
      window.devicePixelRatio || 1,
      2,
      Math.sqrt(MAX_PIXELS / (frame.width * frame.height)),
    );

    if (
      canvas.width !== Math.floor(frame.width * ratio) ||
      canvas.height !== Math.floor(frame.height * ratio)
    ) {
      renderer.setDrawingBufferSize(frame.width, frame.height, ratio);
    }

    needsRender = true;
  };

  const project = (x: number, v: number, index: number) => {
    corner.set(x, v, 0);
    corner.applyMatrix4(mac.lid.matrixWorld).project(camera);
    quad[index * 2] = (corner.x * 0.5 + 0.5) * frame.width - frame.left;
    quad[index * 2 + 1] = (0.5 - corner.y * 0.5) * frame.height - frame.top;
  };

  const isStill = () =>
    reduce.matches || narrow.matches || host.closest(".is-reduced") !== null;

  const wake = (enter: number, screenOn: number) => {
    if (!rig) return;

    if (enter >= 1) {
      if (lastMacIn !== "") {
        lastMacIn = "";
        rig.style.removeProperty("--mac-in");
      }

      if (lastMacOn !== "") {
        lastMacOn = "";
        rig.style.removeProperty("--mac-on");
      }
    } else {
      const macIn = clamp(enter / 0.22).toFixed(3);
      const macOn = screenOn.toFixed(3);

      if (macIn !== lastMacIn) {
        lastMacIn = macIn;
        rig.style.setProperty("--mac-in", macIn);
      }

      if (macOn !== lastMacOn) {
        lastMacOn = macOn;
        rig.style.setProperty("--mac-on", macOn);
      }
    }

    if (enter > 0.5 && !host.hasAttribute("data-on")) host.dataset.on = "";
  };

  const draw = () => {
    if (disposed || frame.width === 0 || frame.lidWidth === 0) return;

    const now = performance.now();
    const still = isStill();
    const away = still ? 0 : 1 - clamp(progress);
    const walk = 1 - away;

    if (still) {
      walkSettle = walk >= 0.5 ? 1 : 0;
      walkSettleAt = 0;
    } else if (walk >= 0.92) {
      if (walkSettleAt === 0) walkSettleAt = now;
      walkSettle = clamp((now - walkSettleAt) / WALK.settleMs);
    } else if (walk < 0.85) {
      walkSettle = 0;
      walkSettleAt = 0;
    }

    const settling = !still && walk >= 0.92 && walkSettle < 1;

    const waking = !entered;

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

    const blending = sceneMix < 1;

    if (
      !waking &&
      !needsRender &&
      !blending &&
      !settling &&
      Math.abs(away - lastAway) <= 1e-6 &&
      Math.abs(look.x - lastLookX) <= 1e-6 &&
      Math.abs(look.y - lastLookY) <= 1e-6
    ) {
      return;
    }

    needsRender = false;
    lastAway = away;
    lastLookX = look.x;
    lastLookY = look.y;

    if (blending) sceneMix = clamp((now - sceneMixedAt) / SCENE_MIX_MS);

    const alive = away * eased;
    const walkLight = smooth(walk);

    const yaw = HERO.yaw * away + look.x * LOOK.yaw * alive;

    const pitch =
      WALK.pitch * walk +
      HERO.pitch * away +
      look.y * LOOK.pitch * alive +
      ENTER.pitch * (1 - eased);

    const openEase = 1 - (1 - walkSettle) ** 3;

    const extraOpen =
      (WALK.openSettled - WALK.open) *
      smooth(clamp((walk - 0.85) / 0.15)) *
      openEase;

    const open = (WALK.open + extraOpen) * walk + HERO.open * away;

    mac.hinge.rotation.x =
      Math.PI / 2 - (ENTER.shut + (open - ENTER.shut) * eased);
    mac.rig.scale.setScalar(1 + (WALK.scale - 1) * walk);
    mac.rig.rotation.set(pitch, yaw, 0);
    mac.rig.position.set(
      0,
      DECK + WALK.y * walk - ENTER.sink * (1 - eased),
      MAC.depth * 0.45 + WALK.z * walk,
    );
    mac.rig.updateMatrixWorld(true);

    const hingeDelta = Math.abs(mac.hinge.rotation.x - shadowAngle);

    const settledShadow =
      !waking &&
      Math.abs(look.toX - look.x) <= 0.0005 &&
      Math.abs(look.toY - look.y) <= 0.0005;

    if (
      walkLight < 0.98 &&
      (!Number.isFinite(shadowAngle) ||
        hingeDelta > 0.04 ||
        (((waking && entered) || away < 0.0005 || settledShadow) &&
          hingeDelta > 0.0005))
    ) {
      shadowAngle = mac.hinge.rotation.x;
      renderer.shadowMap.needsUpdate = true;
    }

    const screenOn = smooth(clamp((enter - 0.46) / 0.4));
    scene.environmentIntensity =
      (dark ? 0.82 : 1.12) * (1 - walkLight) + 0.055 * walkLight;
    key.intensity = 1.25 * (1 - walkLight);
    rim.intensity = 0.75 * walkLight;
    displayLight.intensity = (dark ? 850 : 7800) * screenOn * (1 - walkLight);

    mac.lid.localToWorld(lidOrigin.set(0, 0, 0.03));
    mac.machine.worldToLocal(lidOrigin);
    mac.lid.localToWorld(lidUp.set(0, 1, 0.03));
    mac.machine.worldToLocal(lidUp).sub(lidOrigin).normalize();
    mac.lid.localToWorld(lidNormal.set(0, 0, 1.03));
    mac.machine.worldToLocal(lidNormal).sub(lidOrigin).normalize();
    mac.machine.worldToLocal(camMachPos.copy(camera.position));

    mac.updateLighting({
      walkMix: walkLight,
      screenOn,
      screenMix: smooth(sceneMix),
      screenA: texA,
      screenB: texB,
      lidOrigin,
      lidUp,
      lidNormal,
      camMachPos,
    });

    renderer.render(scene, camera);

    if (waking) wake(enter, screenOn);

    const half = MAC.width / 2;

    project(-half, MAC.lidHeight, 0);
    project(half, MAC.lidHeight, 1);
    project(half, 0, 2);
    project(-half, 0, 3);
    corner.set(0, MAC.lidHeight / 2, 0);
    corner.applyMatrix4(mac.lid.matrixWorld);
    toward.copy(camera.position).sub(corner).normalize();
    facing.set(0, 0, 1).transformDirection(mac.lid.matrixWorld);

    const incidence = facing.dot(toward);
    setGlass((clamp(1 - incidence) * (1 - walkLight * 0.85)).toFixed(2));

    const matrix =
      incidence > 0.03
        ? homography(frame.lidWidth, frame.lidHeight, quad)
        : null;

    // INVARIANT: a lid seen from behind is hidden by opacity, because a child that sets its own visibility would show through.
    setLid(matrix ?? "", matrix ? "" : "0");
  };

  /** The resting hero glides as one composited layer. Only a change of 3D pose or scene light fade needs another render. */
  const moving = () =>
    !entered ||
    sceneMix < 1 ||
    (!isStill() && progress >= 0.92 && walkSettle < 1) ||
    (!isStill() &&
      progress < 0.99 &&
      Math.max(Math.abs(look.toX - look.x), Math.abs(look.toY - look.y)) >
        0.0005);

  const run = () => {
    if (!raf && !disposed && seen && !document.hidden)
      raf = requestAnimationFrame(tick);
  };

  const tick = () => {
    raf = 0;

    if (disposed || !seen || document.hidden) return;
    const value = Number.parseFloat(host.style.getPropertyValue("--mac"));

    if (Number.isFinite(value)) progress = value;
    draw();

    if (moving()) run();
  };

  const point = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;

    look.toX = (event.clientX / window.innerWidth) * 2 - 1;
    look.toY = (event.clientY / window.innerHeight) * 2 - 1;

    if (moving()) run();
  };

  const shown = new IntersectionObserver(([entry]) => {
    seen = entry?.isIntersecting ?? true;
    run();
  });

  const refit = () => {
    measure();
    run();
  };

  const redraw = () => {
    needsRender = true;
    run();
  };

  const styled = new MutationObserver(() => {
    const pose = Number.parseFloat(host.style.getPropertyValue("--mac"));

    if (!Number.isFinite(pose) || pose === progress) return;

    if (disposed || !seen || document.hidden) return;

    cancelAnimationFrame(raf);
    tick();
  });

  const themed = new MutationObserver(() => {
    const next = root.classList.contains("dark");

    if (next === dark) return;
    dark = next;
    dress();
    run();
  });

  const sized = new ResizeObserver(refit);

  styled.observe(host, { attributes: true, attributeFilter: ["style"] });
  themed.observe(root, { attributes: true, attributeFilter: ["class"] });
  sized.observe(canvas);
  sized.observe(lid);
  shown.observe(canvas);
  reduce.addEventListener("change", redraw);
  narrow.addEventListener("change", refit);
  canvas.addEventListener("webglcontextrestored", redraw);
  window.addEventListener("pointermove", point, { passive: true });
  document.addEventListener("visibilitychange", run);
  measure();
  tick();
  host.dataset.gl = "";

  const setScene = (next: ScreenScene) => {
    if (next === curScene) return;
    prevScene = curScene;
    curScene = next;
    texA = screenLights.get(prevScene, dark);
    texB = screenLights.get(curScene, dark);

    if (reduce.matches || host.closest(".is-reduced") !== null) {
      sceneMix = 1;
      texA = texB;
    } else {
      sceneMix = 0;
      sceneMixedAt = performance.now();
    }

    needsRender = true;
    run();
  };

  return {
    setScene,
    dispose: () => {
      disposed = true;
      styled.disconnect();
      themed.disconnect();
      sized.disconnect();
      shown.disconnect();
      cancelAnimationFrame(raf);
      reduce.removeEventListener("change", redraw);
      narrow.removeEventListener("change", refit);
      canvas.removeEventListener("webglcontextrestored", redraw);
      window.removeEventListener("pointermove", point);
      document.removeEventListener("visibilitychange", run);
      delete host.dataset.gl;
      delete host.dataset.on;
      rig?.style.removeProperty("--mac-in");
      rig?.style.removeProperty("--mac-on");
      lid.style.transform = "";
      lid.style.opacity = "";
      glass?.style.removeProperty("--glass-angle");
      lastLidTransform = "";
      lastLidOpacity = "";
      lastGlassAngle = "";
      lastMacIn = "";
      lastMacOn = "";
      key.shadow.dispose();
      key.dispose();
      rim.dispose();
      screenLights.dispose();
      mac.dispose();
      environment.dispose();
      renderer.dispose();
    },
  };
}
