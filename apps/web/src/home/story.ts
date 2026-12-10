import { subscribeTheme } from "../lib/theme";
import {
  type DiscTrack,
  clamp01,
  DISC_RANGE,
  createScrollTimeline,
  discFrames,
  discScale,
  ramp,
  rangeFrames,
  reach,
  smooth,
  wipeRadius,
} from "./disc-frames";
import {
  KIND,
  type Kind,
  RAIN_SPAN,
  WINDOW_COUNT,
  createParticles,
  type ParticleFrame,
  type Particles,
  type Vec4,
} from "./particles";
import {
  FIXED_TONES,
  type Tones,
  readTones,
  toneBg,
  toneFg,
  toneFgUnit,
} from "./tones";

const ACTS = [
  "00 Intro",
  "01 Scattered",
  "02 Gathered",
  "03 Side by side",
  "04 Build, then review",
  "05 Also in Omnyo",
  "06 Yours",
  "07 One place",
] as const;

const MAX_DPR = 2;

const MAX_PHONE_DPR = 1.5;

const PHONE_PARTICLES = 6000;

const DESKTOP_PARTICLES = 12000;

const STREAM_MARGIN = 64;

const IDLE_MARGIN = 0;

const TEXT_STEPS = 4;

const SETTLE_MS = 800;

const REFRESH_FRAMES = 30;

const INTRO_MS = 2400;

const NAV_HEIGHT = 68;

const PHONE_MAX_WIDTH = 820;

const HERO_WIPE = [0.3, 0.62] as const;

const PHONE_APP_WIPE = [0.1, 0.4] as const;

const DISC_RING = 2;

const DISC_TAIL = 3;

const DISC_HIDE = 1;

const STORY_MARK_RISE = 0.03;

const STORY_VH = {
  rain: 90,
  lines: [-10, 14, 40, 76],
  waiting: 76,
  gather: [86, 20],
  flow: [84, 56],
  light: [98, 38],
  act: 104,
  orbit: [100, 48],
  title: 112,
  sub: 128,
  with: [120, 12],
  rise: [96, 64],
  leave: [172, 14],
} as const;

const MAC_TILT = [0.14, 1.02] as const;

const MAC_SPRING = 6.5;

const MAC_LANDED = 0.93;

const MAC_DOTS = [0.42, 0.26] as const;

const QUAD_RADIUS = 18;

const progressVar = (element: HTMLElement) =>
  element.dataset.progress === "local" ? "--sp" : "--p";

const windowStart = (index: number) =>
  ((index / WINDOW_COUNT) * 0.85 + 0.075) * (1 - RAIN_SPAN);

interface Wipe {
  t: number;
  x: number;
  y: number;
  stage: number;
  disc?: HTMLElement | null;
}

const centerOf = (rect: DOMRect | undefined, vw: number, vh: number) =>
  rect
    ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    : { x: vw / 2, y: vh / 2 };

const FOLLOWS = 4;

const wipeOrder = (elements: readonly (HTMLElement | null)[]) =>
  elements
    .map((_, index) => index)
    .sort((a, b) => {
      const first = elements[a];
      const second = elements[b];

      if (!first || !second || first === second) return a - b;

      return first.compareDocumentPosition(second) & FOLLOWS ? -1 : 1;
    });

export function startStory(
  root: HTMLElement,
  reduced: boolean,
  {
    previewNav: nav,
    labels = ACTS,
    onProductProgress,
    productStage = false,
    productMorph = false,
    themed = false,
  }: {
    previewNav: HTMLElement | null;
    labels?: readonly string[];
    onProductProgress?: (progress: number) => void;
    productStage?: boolean;
    productMorph?: boolean;
    themed?: boolean;
  },
) {
  let tones: Tones = themed ? readTones(getComputedStyle(root)) : FIXED_TONES;

  const bgAt = (stage: number) => toneBg(tones, stage);

  const fgAt = (stage: number) => toneFg(tones, stage);

  const cache = new WeakMap<HTMLElement, Map<string, string>>();

  const setVar = (element: HTMLElement, name: string, value: string) => {
    let entries = cache.get(element);

    if (!entries) {
      entries = new Map();
      cache.set(element, entries);
    }

    if (entries.get(name) === value) return;
    entries.set(name, value);
    element.style.setProperty(name, value);
  };

  const numbers = new WeakMap<Element, Map<string, number>>();

  const setNumber = (
    element: HTMLElement | SVGElement,
    name: string,
    value: number,
  ) => {
    let entries = numbers.get(element);

    if (!entries) {
      entries = new Map();
      numbers.set(element, entries);
    }

    const step = Math.round(value * 10000);

    if (entries.get(name) === step) return;
    entries.set(name, step);
    element.style.setProperty(name, String(step / 10000));
  };

  const scene = (name: string) =>
    root.querySelector<HTMLElement>(`[data-scene="${name}"]`);

  const anchor = (name: string) =>
    root.querySelector<HTMLElement>(`[data-anchor="${name}"]`);

  const scenes = {
    hero: scene("hero"),
    story: scene("story"),
    app: scene("app"),
    review: scene("review"),
    more: scene("more"),
    yours: scene("yours"),
    cta: scene("cta"),
    footer: scene("footer"),
  };

  const flows = [...root.querySelectorAll<HTMLElement>("[data-flow]")];

  const heroMark = anchor("hero-mark");
  const storyMark = anchor("story-mark");
  const ctaMark = anchor("cta-mark");
  const stream = anchor("stream");
  const winLayer = root.querySelector<HTMLElement>("[data-win-layer]");
  const windows = [...root.querySelectorAll<HTMLElement>("[data-win]")];
  const lines = [...root.querySelectorAll<HTMLElement>("[data-line]")];
  const navLabel = nav?.querySelector<HTMLElement>("[data-act-label]") ?? null;

  const progressBar =
    nav?.querySelector<HTMLElement>("[data-nav-progress]") ?? null;

  const navShade = nav?.querySelector<HTMLElement>("[data-nav-shade]") ?? null;
  const storyPin = scenes.story?.querySelector<HTMLElement>(".story-pin");

  const storyLabelA =
    storyPin?.querySelector<HTMLElement>(".story-label--a") ?? null;

  const storyLabelB =
    storyPin?.querySelector<HTMLElement>(".story-label--b") ?? null;

  const storyLinesEl =
    storyPin?.querySelector<HTMLElement>(".story-lines") ?? null;

  const storyOrbit =
    storyPin?.querySelector<SVGSVGElement>(".story-orbit") ?? null;

  const storyGathered =
    storyPin?.querySelector<HTMLElement>(".story-gathered") ?? null;

  const storyTitle =
    storyPin?.querySelector<HTMLElement>(".story-title") ?? null;

  const productFrame = productMorph ? anchor("product-frame") : null;

  const productPin = productFrame
    ? (scenes.app?.querySelector<HTMLElement>(".pin") ?? null)
    : null;

  const productSurface = productFrame?.firstElementChild ?? null;
  const mac = anchor("mac");
  const siteNav = root.querySelector<HTMLElement>(":scope > .site-nav");
  const corners = mac ? [...mac.querySelectorAll<HTMLElement>(".mac-q")] : [];
  const quad: ParticleFrame["quad"] = [0, 0, 0, 0, 0, 0, 0, 0];

  const veil = root.querySelector<HTMLElement>("[data-veil]");

  const veilRing = veil?.querySelector<HTMLElement>(".veil-ring");
  const veilFill = veil?.querySelector<HTMLElement>(".veil-fill");

  const disc = (name: string) =>
    root.querySelector<HTMLElement>(`[data-disc="${name}"]`);

  const discs = { hero: disc("hero"), story: disc("story"), app: disc("app") };

  const navDisc = (name: string) =>
    navShade?.querySelector<HTMLElement>(`[data-nav-disc="${name}"]`) ?? null;

  const navDiscs = {
    hero: navDisc("hero"),
    story: navDisc("story"),
    app: navDisc("app"),
  };

  let discRadius = 1;
  let discHalf = 1;
  let storyMarkBase = { x: 0, y: 0 };
  let storyDiscBase = { x: 0, y: 0 };
  let shadeOrigin = { x: 0, y: 0 };
  const discTimeline = createScrollTimeline();

  const discRuns = new Map<
    HTMLElement,
    { key: string; animation: Animation; effect: KeyframeEffect }
  >();

  const stopDisc = (element: HTMLElement) => {
    discRuns.get(element)?.animation.cancel();
    discRuns.delete(element);
  };

  const stopDiscs = () => {
    for (const element of [...discRuns.keys()]) stopDisc(element);
  };

  const runDisc = (
    element: HTMLElement,
    track: DiscTrack,
    place: (scroll: number) => { x: number; y: number },
    vw: number,
    vh: number,
  ) => {
    if (!discTimeline) return;
    const tail = vh * DISC_TAIL;
    const coverHeight = Math.max(vh, window.screen.height);
    const center = track.center(track.start);
    const from = place(track.start);
    const to = place(track.start + track.length);

    const key = [
      vw,
      vh,
      coverHeight,
      track.start,
      track.length,
      center.x,
      center.y,
      from.x,
      from.y,
      to.x,
      to.y,
      discHalf,
    ]
      .map(Math.round)
      .join("|");

    const run = discRuns.get(element);

    if (run?.key === key) return;

    const frames = rangeFrames(
      discFrames(track, tail, vw, vh, discRadius, coverHeight),
    ).map(({ offset, scroll, scale }) => {
      const { x, y } = place(scroll);

      return {
        offset,
        transform: `translate(${(x - discHalf).toFixed(2)}px, ${(y - discHalf).toFixed(2)}px) scale(${scale.toFixed(4)})`,
      };
    });

    if (run) {
      run.effect.setKeyframes(frames);
      run.key = key;

      return;
    }

    const animation = element.animate(frames, {
      timeline: discTimeline,
      rangeStart: "0px",
      rangeEnd: `${DISC_RANGE}px`,
      fill: "both",
      easing: "linear",
    });

    if (animation.effect instanceof KeyframeEffect) {
      discRuns.set(element, { key, animation, effect: animation.effect });
    }
  };

  const canvas = root.querySelector<HTMLCanvasElement>("[data-particles]");
  const pins: HTMLElement[] = [];

  for (const element of [winLayer, storyMark, stream, ctaMark]) {
    const pin = element?.closest<HTMLElement>(".pin");

    if (pin && !pins.includes(pin)) pins.push(pin);
  }

  const toned = [...flows, scenes.yours, productStage ? scenes.app : null];

  const flag = (
    element: HTMLElement | null | undefined,
    name: string,
    value: string | null,
  ) => {
    if (!element) return;

    if (value === null) {
      if (element.dataset[name] !== undefined) delete element.dataset[name];

      return;
    }

    if (element.dataset[name] !== value) element.dataset[name] = value;
  };

  const clearMarks = () => {
    delete root.dataset.reveal;

    if (siteNav) delete siteNav.dataset.macVisible;

    if (mac) delete mac.dataset.macHidden;

    flag(canvas, "empty", null);
    flag(veil, "wiping", null);

    for (const element of toned) {
      if (element) delete element.dataset.tone;
    }

    delete root.dataset.morph;

    if (mac) delete mac.dataset.macRest;

    for (const element of Object.values(scenes)) {
      if (element) delete element.dataset.idle;
    }

    for (const element of flows) {
      delete element.dataset.idle;
    }
  };

  const setStoryVars = (
    gather: number,
    orbit: number,
    rise: number,
    withVal: number,
    leave: number,
  ) => {
    for (const element of [storyLabelA, winLayer, storyLinesEl]) {
      if (element) setNumber(element, "--gather", gather);
    }

    if (storyOrbit) setNumber(storyOrbit, "--orbit", orbit);

    for (const element of [storyMark, storyOrbit, storyGathered]) {
      if (element) setNumber(element, "--rise", rise);
    }

    if (storyLabelB) setNumber(storyLabelB, "--with", withVal);

    for (const element of [storyLabelB, storyOrbit, storyGathered]) {
      if (element) setNumber(element, "--leave", leave);
    }
  };

  if (reduced) {
    clearMarks();

    for (const [name, element] of Object.entries(scenes)) {
      if (element) {
        setNumber(element, progressVar(element), name === "story" ? 0.42 : 1);
      }
    }

    for (const element of flows) {
      setNumber(element, progressVar(element), 1);
    }

    for (const element of windows) {
      setNumber(element, "--w", 1);
      element.classList.add("is-live");
    }

    for (const element of lines) flag(element, "state", "on");

    if (storyPin) {
      setStoryVars(0, 1, 0.5, 0, 0);
      flag(storyPin, "title", "");
      flag(storyPin, "sub", "");
    }

    const paintBase = () => {
      setVar(root, "--bg", bgAt(0));
      setVar(root, "--fg", fgAt(0));
    };

    paintBase();
    onProductProgress?.(0);

    return themed
      ? subscribeTheme(() => {
          tones = readTones(getComputedStyle(root));
          paintBase();
        })
      : () => {};
  }

  let tone = 0;

  for (const element of flows) {
    if (element.dataset.wipe) tone = element.dataset.wipe === "stage" ? 1 : 0;
    element.dataset.tone = tone ? "stage" : "base";
  }

  if (scenes.yours) scenes.yours.dataset.tone = "stage";

  if (productStage && scenes.app) scenes.app.dataset.tone = "stage";

  root.dataset.reveal = "on";

  const bento =
    flows.find((element) => element.classList.contains("bento")) ?? null;

  const bentoHead =
    bento?.querySelector<HTMLElement>(":scope > .band-head") ?? null;

  const bentoGrid =
    bento?.querySelector<HTMLElement>(":scope > .bento-grid") ?? null;

  const revealer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting && entry.boundingClientRect.top > 0) {
          continue;
        }

        if (entry.target instanceof HTMLElement) {
          const revealTarget =
            entry.target === bento && bentoHead ? bentoHead : entry.target;

          revealTarget.dataset.in = "";
        }

        revealer.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -12% 0px" },
  );

  for (const element of flows) {
    if (element.dataset.in === undefined) revealer.observe(element);
  }

  const warmer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting && entry.boundingClientRect.top > 0) {
          continue;
        }

        if (entry.target instanceof HTMLElement) {
          if (entry.target === bento) {
            if (bentoHead) bentoHead.dataset.warm = "";

            if (bentoGrid) bentoGrid.dataset.tilesWarm = "";
          } else {
            entry.target.dataset.warm = "";
          }

          for (const image of entry.target.querySelectorAll<HTMLImageElement>(
            'img[loading="lazy"]',
          )) {
            image.loading = "eager";
            void image.decode?.().catch(() => {});
          }
        }

        warmer.unobserve(entry.target);
      }
    },
    { rootMargin: "2000px 0px" },
  );

  for (const element of flows) {
    if (element.dataset.in === undefined) warmer.observe(element);
  }

  let particles: ReturnType<typeof createParticles> | null = null;
  let particlesFailed = false;
  let morphReady = Boolean(productMorph && canvas && productPin);

  if (morphReady) root.dataset.morph = "";

  const ensureParticles = () => {
    if (particles || particlesFailed || !canvas) return particles;

    try {
      particles = createParticles(
        canvas,
        window.innerWidth < 720 ? PHONE_PARTICLES : DESKTOP_PARTICLES,
      );
    } catch (error) {
      console.error("Particle field failed to start", error);
      particlesFailed = true;
    }

    if (particles && !particles.ready) {
      particles.dispose();
      particles = null;
      particlesFailed = true;
    }

    if (particlesFailed && morphReady) {
      morphReady = false;
      delete root.dataset.morph;
    }

    return particles;
  };

  let layoutKey = "";
  let drawn = false;
  let macTilt = 0;
  let macSpeed = 0;
  let macAt = 0;
  let macMoving = false;
  const view = { w: window.innerWidth, h: window.innerHeight };

  const sizeParticles = (activeParticles: Particles) => {
    const dpr = Math.min(
      window.devicePixelRatio || 1,
      view.w < 720 ? MAX_PHONE_DPR : MAX_DPR,
    );

    const key = `${view.w}x${view.h}@${dpr}`;

    if (key !== layoutKey) {
      layoutKey = key;
      activeParticles.resize(view.w, view.h, dpr);

      return true;
    }

    return false;
  };

  let particleWarmScheduled = false;
  let particleWarmRic: number | null = null;
  let particleWarmTimer: number | null = null;

  const warmEnsure = () => {
    const active = ensureParticles();

    if (active) sizeParticles(active);
  };

  const warmParticles = () => {
    if (particleWarmScheduled || particles || particlesFailed || !canvas) {
      return;
    }

    particleWarmScheduled = true;

    const ric = window.requestIdleCallback;

    if (typeof ric === "function") {
      particleWarmRic = ric(
        () => {
          particleWarmRic = null;
          warmEnsure();
        },
        { timeout: 1000 },
      );

      return;
    }

    particleWarmTimer = window.setTimeout(() => {
      particleWarmTimer = null;
      warmEnsure();
    }, 150);
  };

  const pointerTarget = { x: -9999, y: -9999, inside: false };
  const pointer = { x: -9999, y: -9999, on: 0, tilt: 0 };

  const handlePointer = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    pointerTarget.x = event.clientX - view.w / 2;
    pointerTarget.y = view.h / 2 - event.clientY;
    pointerTarget.inside = true;

    if (pointer.x < -9000) {
      pointer.x = pointerTarget.x;
      pointer.y = pointerTarget.y;
    }
  };

  const handleLeave = () => {
    pointerTarget.inside = false;
  };

  const viewport = { w: window.innerWidth, h: window.innerHeight };
  let navHeight = NAV_HEIGHT;
  const layoutRects = new Map<HTMLElement, DOMRect>();
  const pinHeights = new Map<HTMLElement, number>();

  type PinLayout = {
    pin: HTMLElement | null;
    section: HTMLElement | null;
    pinLeftRelSec: number;
    pinHeight: number;
    left: number;
    top: number;
    width: number;
    height: number;
  };

  const pinLayouts = new Map<HTMLElement, PinLayout>();
  let layoutDirty = true;
  let scrollable = 1;

  const layoutRect = (element: HTMLElement) => {
    let rect = layoutRects.get(element);

    if (!rect) {
      const measured = element.getBoundingClientRect();
      rect = new DOMRect(
        measured.left + window.scrollX,
        measured.top + window.scrollY,
        measured.width,
        measured.height,
      );
      layoutRects.set(element, rect);
    }

    return new DOMRect(
      rect.x - window.scrollX,
      rect.y - window.scrollY,
      rect.width,
      rect.height,
    );
  };

  const pinnedRectOf = (element: HTMLElement | null): DOMRect | undefined => {
    if (!element) return undefined;

    let cached = pinLayouts.get(element);

    if (!cached) {
      const pin = element.closest<HTMLElement>(".pin");

      if (!pin) {
        const rect = layoutRect(element);

        cached = {
          pin: null,
          section: null,
          pinLeftRelSec: 0,
          pinHeight: 0,
          left: rect.left + window.scrollX,
          top: rect.top + window.scrollY,
          width: rect.width,
          height: rect.height,
        };
      } else {
        const elRect = element.getBoundingClientRect();
        const pinRect = pin.getBoundingClientRect();
        const section = pin.parentElement;
        const secRect = section?.getBoundingClientRect();
        let height = pinHeights.get(pin);

        if (height === undefined) {
          height = pin.offsetHeight;
          pinHeights.set(pin, height);
        }

        cached = {
          pin,
          section,
          pinLeftRelSec: secRect ? pinRect.left - secRect.left : pinRect.left,
          pinHeight: height,
          left: elRect.left - pinRect.left,
          top: elRect.top - pinRect.top,
          width: elRect.width,
          height: elRect.height,
        };
      }

      pinLayouts.set(element, cached);
    }

    if (!cached.pin || !cached.section) {
      return new DOMRect(
        cached.left - window.scrollX,
        cached.top - window.scrollY,
        cached.width,
        cached.height,
      );
    }

    const secRect = layoutRect(cached.section);

    const pinTop = Math.max(
      secRect.top,
      Math.min(0, secRect.bottom - cached.pinHeight),
    );

    const pinLeft = secRect.left + cached.pinLeftRelSec;

    return new DOMRect(
      pinLeft + cached.left,
      pinTop + cached.top,
      cached.width,
      cached.height,
    );
  };

  const handleResize = () => {
    layoutDirty = true;
    viewport.w = window.innerWidth;
    viewport.h = window.innerHeight;
    view.w = canvas?.clientWidth || viewport.w;
    view.h = canvas?.clientHeight || viewport.h;
    navHeight = nav?.offsetHeight || NAV_HEIGHT;
    const discSize = discs.story?.offsetWidth ?? 0;
    discHalf = Math.max(1, discSize / 2);
    discRadius = Math.max(1, discSize / 2 - DISC_RING);

    storyMarkBase = {
      x: storyMark?.offsetLeft ?? 0,
      y: storyMark?.offsetTop ?? 0,
    };

    storyDiscBase = {
      x: discs.story?.offsetLeft ?? 0,
      y: discs.story?.offsetTop ?? 0,
    };

    const shade = navShade?.getBoundingClientRect();
    shadeOrigin = { x: shade?.left ?? 0, y: shade?.top ?? 0 };
  };

  handleResize();

  window.addEventListener("resize", handleResize);
  window.visualViewport?.addEventListener("resize", handleResize);
  window.addEventListener("pointermove", handlePointer);
  document.documentElement.addEventListener("pointerleave", handleLeave);

  const startedAt = performance.now();
  let raf = 0;
  let last = startedAt;

  const measure = (element: HTMLElement | null, vh: number) => {
    if (!element) return { p: 0, e: 0, rect: null };
    const rect = layoutRect(element);

    return {
      p: clamp01(-rect.top / Math.max(1, rect.height - vh)),
      e: clamp01((vh - rect.top) / vh),
      rect,
    };
  };

  const markFrom = (rect: DOMRect | undefined, rotation: number): Vec4 => {
    if (!rect) return [0, 0, 0, rotation];

    return [
      rect.left + rect.width / 2 - view.w / 2,
      view.h / 2 - (rect.top + rect.height / 2),
      Math.min(rect.width, rect.height),
      rotation,
    ];
  };

  const liveWindows = windows.map(() => false);

  const windowRects: Vec4[] = Array.from(
    { length: WINDOW_COUNT },
    () => [0, 0, 0, 0] as Vec4,
  );

  const windowLayout = windows.map((): [number, number] => [0, 0]);

  let order: number[] | null = null;

  const isPinned = (pin: HTMLElement) => {
    const track = pin.parentElement ? layoutRect(pin.parentElement) : null;
    let height = pinHeights.get(pin);

    if (height === undefined) {
      height = pin.offsetHeight;
      pinHeights.set(pin, height);
    }

    return Boolean(track && track.top < 0 && track.bottom > height);
  };

  const canvasPlace = (morphing: boolean, phone: boolean) => {
    if (!phone) return { rides: false, x: 0, y: 0 };

    const page = layoutRect(root);

    return {
      rides:
        page.bottom >= view.h &&
        !pins.some(isPinned) &&
        !(morphing && productPin && isPinned(productPin)),
      x: -page.left,
      y: -page.top,
    };
  };

  let lastCanvasRides: boolean | null = null;

  const placeCanvas = ({ rides, x, y }: ReturnType<typeof canvasPlace>) => {
    if (!canvas) return;

    if (rides !== lastCanvasRides) {
      lastCanvasRides = rides;
      canvas.classList.toggle("is-riding", rides);
    }

    setVar(
      canvas,
      "transform",
      rides ? `translate3d(${x}px, ${y}px, 0)` : "none",
    );
  };

  const advanceCamera = (climb: number, macVisible = true) => {
    const tiltTarget = smooth(
      clamp01((climb - MAC_TILT[0]) / (MAC_TILT[1] - MAC_TILT[0])),
    );

    if (!macVisible) {
      macTilt = tiltTarget;
      macSpeed = 0;
      macMoving = false;
      macAt = 0;

      return;
    }

    const tiltAt = performance.now();

    if (macAt === 0) {
      macTilt = tiltTarget;
    } else {
      const dt = Math.min(64, tiltAt - macAt) / 1000;
      const gap = macTilt - tiltTarget;
      const pull = macSpeed + MAC_SPRING * gap;
      const decay = Math.exp(-MAC_SPRING * dt);

      macTilt = tiltTarget + (gap + pull * dt) * decay;
      macSpeed = (macSpeed - MAC_SPRING * pull * dt) * decay;
    }

    macAt = tiltAt;
    macMoving =
      Math.abs(tiltTarget - macTilt) > 0.0015 || Math.abs(macSpeed) > 0.004;

    if (!macMoving) {
      macTilt = tiltTarget;
      macSpeed = 0;
    }

    if (mac) {
      setNumber(mac, "--mac", macTilt);
      flag(mac, "macRest", macTilt < 0.005 ? "" : null);
    }

    flag(productPin, "landed", macTilt >= MAC_LANDED ? "" : null);
  };

  let pinnedRange: {
    start: number;
    travel: number;
    end: number;
    heroIdleAfter: number;
    storyIdleBefore: number | null;
  } | null = null;

  const updateDom = (vw: number, vh: number) => {
    if (layoutDirty) {
      layoutRects.clear();
      pinHeights.clear();
      pinLayouts.clear();
      scrollable = document.documentElement.scrollHeight - vh;
      windows.forEach((element, index) => {
        const rect = windowRects[index];

        if (!rect) return;
        windowLayout[index] = [element.offsetLeft, element.offsetTop];
        rect[2] = element.offsetWidth;
        rect[3] = element.offsetHeight;
      });
      layoutDirty = false;
    }

    const phone = vw <= PHONE_MAX_WIDTH;
    const morphing = morphReady;
    const place = canvasPlace(morphing, phone);
    const hero = measure(scenes.hero, vh);
    const story = measure(scenes.story, vh);
    const app = measure(scenes.app, vh);
    const review = measure(scenes.review, vh);
    const more = measure(scenes.more, vh);
    const yours = measure(scenes.yours, vh);
    const cta = measure(scenes.cta, vh);
    const footer = measure(scenes.footer, vh);

    const heroRect = pinnedRectOf(heroMark);

    const storyActive = Boolean(
      story.rect && story.rect.top < vh && story.rect.bottom > 0,
    );

    const storyY = story.rect ? (-story.rect.top / vh) * 100 : -100;

    const during = ([start, length]: readonly [number, number]) =>
      ramp(storyY, start, length);

    const storyRise = during(STORY_VH.rise);
    const baseStoryRect = pinnedRectOf(storyMark);

    const storyRect =
      storyActive && baseStoryRect
        ? new DOMRect(
            baseStoryRect.left,
            baseStoryRect.top + (0.5 - storyRise) * vh * STORY_MARK_RISE,
            baseStoryRect.width,
            baseStoryRect.height,
          )
        : baseStoryRect;

    const ctaRect = pinnedRectOf(ctaMark);
    const streamRect = pinnedRectOf(stream);
    const titleRect = storyActive ? pinnedRectOf(storyTitle) : undefined;

    const surfaceRect =
      morphing && app.rect && app.rect.top < vh && app.rect.bottom > 0
        ? productSurface?.getBoundingClientRect()
        : undefined;

    const layerRect = pinnedRectOf(winLayer);

    windows.forEach((_, index) => {
      const rect = windowRects[index];
      const layout = windowLayout[index];

      if (!rect || !layout) return;
      rect[0] = (layerRect?.left ?? 0) + layout[0];
      rect[1] = (layerRect?.top ?? 0) + layout[1];
    });

    const s1 =
      ramp(story.e, 0.4, 0.6) * 0.3 + ramp(storyY, 0, STORY_VH.rain) * 0.7;

    const s2 = during(STORY_VH.flow);
    const arrive = smooth(app.e);
    const s4 = ramp(yours.e, 0.25, 0.6);
    const s5 = ramp(cta.e, 0.2, 0.7);

    const legs: [Kind, Kind, number][] = [
      [KIND.field, KIND.frame, arrive],
      [KIND.field, KIND.windows, s1],
      [KIND.windows, KIND.markB, s2],
      [KIND.markB, KIND.stream, s4],
      [KIND.stream, KIND.markC, s5],
    ];

    let leg = 0;
    legs.forEach(([, , progress], index) => {
      if (progress > 0) leg = index;
    });
    const [from, to, t] = legs[leg] ?? legs[0] ?? [KIND.markA, KIND.markA, 0];

    const climb = app.rect && app.rect.top > 0 ? app.e : 1 + app.p;

    if (morphing && to === KIND.frame && t > MAC_DOTS[0] && t < 1) {
      corners.forEach((corner, index) => {
        const rect = corner.getBoundingClientRect();
        quad[index * 2] = rect.left;
        quad[index * 2 + 1] = rect.top;
      });
    }

    const heroCenter = centerOf(heroRect, vw, vh);
    const storyCenter = centerOf(storyRect, vw, vh);
    const ctaCenter = centerOf(ctaRect, vw, vh);

    const flowed = flows.map((element) => measure(element, vh));

    const sourced: [HTMLElement | null, Wipe][] = [
      [
        scenes.story,
        {
          t: ramp(story.e, ...HERO_WIPE),
          ...heroCenter,
          stage: 1,
          disc: discs.hero,
        },
      ],
      [
        scenes.story,
        {
          t: during(STORY_VH.light),
          ...storyCenter,
          stage: 0,
          disc: discs.story,
        },
      ],
      [
        scenes.app,
        productStage
          ? phone
            ? {
                t: ramp(app.e, ...PHONE_APP_WIPE),
                x: vw / 2,
                y: app.rect ? app.rect.top : vh,
                stage: 1,
                disc: discs.app,
              }
            : {
                t: ramp(app.e, 0.22, 0.62),
                ...centerOf(surfaceRect, vw, vh),
                stage: 1,
              }
          : { t: 0, x: 0, y: 0, stage: 0 },
      ],
      [
        scenes.yours,
        {
          t: ramp(yours.e, 0.05, 0.62),
          x: streamRect ? streamRect.left : 0,
          y: streamRect ? streamRect.top + streamRect.height / 2 : vh,
          stage: 1,
        },
      ],
      [scenes.cta, { t: ramp(cta.e, 0.22, 0.5), ...ctaCenter, stage: 0 }],
    ];

    flows.forEach((element, index) => {
      const tone = element.dataset.wipe;

      if (!tone) return;
      sourced.push([
        element,
        {
          t: ramp(flowed[index]?.e ?? 0, 0.08, 0.5),
          x: vw / 2,
          y: vh,
          stage: tone === "stage" ? 1 : 0,
        },
      ]);
    });

    const wipes: Wipe[] = [];

    order ??= wipeOrder(sourced.map(([element]) => element));

    for (const index of order) {
      const wipe = sourced[index]?.[1];

      if (!wipe || wipe.stage === (wipes.at(-1)?.stage ?? 0)) continue;
      wipes.push(wipe);
    }

    let active = -1;
    wipes.forEach((wipe, index) => {
      if (wipe.t > 0) active = index;
    });
    const current = wipes[active];
    const fromStage = active > 0 ? (wipes[active - 1]?.stage ?? 0) : 0;
    const toStage = current?.stage ?? 0;
    const wipeT = current ? smooth(current.t) : 0;
    const vx = current?.x ?? vw / 2;
    const vy = current?.y ?? vh / 2;

    const vr = current ? wipeRadius(wipeT, vx, vy, vw, vh) : 0;

    const textMix = current
      ? Math.round(smooth(ramp(current.t, 0.36, 0.2)) * TEXT_STEPS) / TEXT_STEPS
      : 0;

    const toneMix = fromStage + (toStage - fromStage) * textMix;
    const bgColor = bgAt(toneMix);
    const fgColor = fgAt(toneMix);

    const footTop = footer.rect ? footer.rect.top : vh;

    const sceneProgress: [HTMLElement | null, ReturnType<typeof measure>][] = [
      [scenes.hero, hero],
      [scenes.story, story],
      [scenes.app, app],
      [scenes.review, review],
      [scenes.more, more],
      [scenes.yours, yours],
      [scenes.cta, cta],
    ];

    flows.forEach((element, index) => {
      const entry = flowed[index];

      if (entry) sceneProgress.push([element, entry]);
    });

    const navTone =
      phone && nav
        ? sceneProgress.find(
            ([element, entry]) =>
              element?.dataset.tone !== undefined &&
              entry.rect !== null &&
              entry.rect.top <= navHeight &&
              navHeight < entry.rect.bottom,
          )?.[0]?.dataset.tone
        : undefined;

    const navStage = navTone === undefined ? null : navTone === "stage" ? 1 : 0;

    if (nav) {
      setVar(nav, "--nav-bg", navStage === null ? bgColor : bgAt(navStage));
      setVar(nav, "--nav-fg", navStage === null ? fgColor : fgAt(navStage));
    }

    const macVisible = Boolean(
      (hero.rect && hero.rect.bottom > 0) ||
      (app.rect && app.rect.top < vh && app.rect.bottom > 0),
    );

    if (mac) {
      flag(siteNav, "macVisible", macVisible ? "" : null);
      flag(mac, "macHidden", macVisible ? null : "");
    }

    const moving = wipeT > 0 && wipeT < 1;

    const heroOffset =
      heroRect && story.rect
        ? {
            x: Math.round(heroCenter.x - story.rect.left),
            y: Math.round(heroCenter.y - story.rect.top),
          }
        : null;

    if (discs.hero && heroOffset) {
      setVar(discs.hero, "--dx", `${heroOffset.x}px`);
      setVar(discs.hero, "--dy", `${heroOffset.y}px`);
    }

    let held = false;

    if (phone && discTimeline) {
      const scrolled = window.scrollY;
      const storyTop = story.rect ? story.rect.top + scrolled : null;
      const appTop = app.rect ? app.rect.top + scrolled : null;
      const heroY = heroCenter.y + scrolled;

      const heroPlace = heroOffset ?? { x: 0, y: 0 };
      const still = { x: 0, y: 0 };

      const plans: {
        disc: HTMLElement | null;
        nav: HTMLElement | null;
        track: DiscTrack | null;
        place: { x: number; y: number };
        seen: (scroll: number) => { x: number; y: number };
        tone: number;
      }[] = [
        {
          disc: discs.hero,
          nav: navDiscs.hero,
          track:
            storyTop === null || !heroOffset
              ? null
              : {
                  start: storyTop - vh * (1 - HERO_WIPE[0]),
                  length: vh * HERO_WIPE[1],
                  center: (scroll) => ({ x: heroCenter.x, y: heroY - scroll }),
                },
          place: heroPlace,
          seen: (scroll) => ({ x: heroCenter.x, y: heroY - scroll }),
          tone: 1,
        },
        {
          disc: discs.story,
          nav: navDiscs.story,
          track:
            storyTop === null
              ? null
              : {
                  start: storyTop + (vh * STORY_VH.light[0]) / 100,
                  length: (vh * STORY_VH.light[1]) / 100,
                  center: (scroll) => {
                    const rise = ramp(
                      ((scroll - storyTop) / vh) * 100,
                      ...STORY_VH.rise,
                    );

                    return {
                      x: storyMarkBase.x,
                      y: storyMarkBase.y + (0.5 - rise) * vh * STORY_MARK_RISE,
                    };
                  },
                },
          place: still,
          seen: () => storyDiscBase,
          tone: 0,
        },
        {
          disc: discs.app,
          nav: navDiscs.app,
          track:
            appTop === null || !productStage
              ? null
              : {
                  start: appTop - vh * (1 - PHONE_APP_WIPE[0]),
                  length: vh * PHONE_APP_WIPE[1],
                  center: (scroll) => ({ x: vw / 2, y: appTop - scroll }),
                },
          place: still,
          seen: (scroll) => ({ x: vw / 2, y: (appTop ?? 0) - scroll }),
          tone: 1,
        },
      ];

      for (const { disc: main, nav: copy, track, place, seen, tone } of plans) {
        const done =
          track !== null &&
          scrolled >= track.start + track.length + vh * DISC_HIDE;

        if (main && track && main === current?.disc && !done) held = true;

        const drives: [
          HTMLElement | null,
          (scroll: number) => { x: number; y: number },
        ][] = [
          [main, () => place],
          [
            main ? copy : null,
            (scroll) => {
              const { x, y } = seen(scroll);

              return { x: x - shadeOrigin.x, y: y - shadeOrigin.y };
            },
          ],
        ];

        for (const [element, at] of drives) {
          if (!element) continue;
          setNumber(element, "--ds", 0);

          if (!track) {
            stopDisc(element);
            flag(element, "done", null);
            continue;
          }

          setVar(element, "--disc-in", bgAt(tone));
          runDisc(element, track, at, vw, vh);

          flag(element, "done", done ? "" : null);
        }
      }
    } else {
      stopDiscs();
      const growing = phone && moving ? (current?.disc ?? null) : null;

      for (const element of [discs.hero, discs.story, discs.app]) {
        if (!element) continue;
        const on = element === growing;
        setNumber(element, "--ds", on ? discScale(vr, discRadius) : 0);
        flag(element, "done", null);

        if (on) setVar(element, "--disc-in", bgAt(toStage));
      }
    }

    if (veil && veilRing && veilFill) {
      const grows = moving && !phone;
      flag(veil, "wiping", grows ? "" : null);

      const settledTone =
        current && (!phone || (!moving && !held)) ? toStage : fromStage;

      setVar(veil, "--v-out", bgAt(grows ? fromStage : settledTone));
      setVar(veil, "--v-in", bgAt(toStage));
      const center = `translate3d(${vx.toFixed(1)}px, ${vy.toFixed(1)}px, 0)`;
      setVar(
        veilRing,
        "transform",
        grows ? `${center} scale(${(vr + 2.5) / 256})` : "scale(0)",
      );
      setVar(
        veilFill,
        "transform",
        grows ? `${center} scale(${vr / 256})` : "scale(0)",
      );
    }

    if (navShade) {
      if (navStage !== null) {
        setVar(navShade, "--vr", "99999px");
        setVar(navShade, "--v-in", bgAt(navStage));
        setVar(navShade, "--v-out", bgAt(navStage));
        setNumber(navShade, "--v-edge", 0);
      } else if (phone && current?.disc && discRuns.has(current.disc)) {
        setVar(navShade, "--vr", moving || held ? "0px" : "99999px");
        setVar(navShade, "--v-in", bgAt(toStage));
        setVar(navShade, "--v-out", bgAt(fromStage));
        setNumber(navShade, "--v-edge", 0);
      } else {
        if (moving) {
          setVar(navShade, "--vx", `${vx.toFixed(1)}px`);
          setVar(navShade, "--vy", `${vy.toFixed(1)}px`);
          setVar(navShade, "--vr", `${vr.toFixed(1)}px`);
        } else {
          setVar(navShade, "--vr", current ? "99999px" : "0px");
        }

        setVar(navShade, "--v-in", bgAt(toStage));
        setVar(navShade, "--v-out", bgAt(current ? fromStage : 0));
        setNumber(navShade, "--v-edge", moving ? 1 : 0);
      }

      setVar(
        navShade,
        "--foot-top",
        `${Math.min(Math.max(Math.round(footTop), -1), NAV_HEIGHT + 1)}px`,
      );
    }

    if (progressBar) {
      setVar(
        progressBar,
        "transform",
        `scaleX(${clamp01(window.scrollY / Math.max(1, scrollable)).toFixed(4)})`,
      );
    }

    for (const [element, entry] of sceneProgress) {
      if (!element || !entry.rect) continue;

      const visible = entry.rect.top < vh && entry.rect.bottom > 0;

      if (element === scenes.yours || element === scenes.cta) {
        setNumber(
          element,
          progressVar(element),
          visible
            ? entry.rect.top > 0
              ? entry.e - 1
              : entry.p
            : entry.rect.top >= vh
              ? -1
              : 1,
        );
      }

      const idleTarget = element === bento && bentoHead ? bentoHead : element;

      flag(
        idleTarget,
        "idle",
        entry.rect.top >= vh * (1 + IDLE_MARGIN) ||
          entry.rect.bottom <= -vh * IDLE_MARGIN
          ? ""
          : null,
      );

      if (visible && element !== scenes.app) {
        setVar(element, "--bg", bgColor);
        setVar(element, "--fg", fgColor);
        setNumber(element, "--stage-mix", toneMix);
      }
    }

    const localS1 = Math.min(s1, 1);
    windows.forEach((element, index) => {
      const formed = ramp(localS1, windowStart(index) + RAIN_SPAN * 0.7, 0.1);
      setNumber(element, "--w", formed);
      const live = liveWindows[index] ?? false;

      if (!live && formed >= 0.6) {
        liveWindows[index] = true;
        element.classList.add("is-live");
      } else if (live && formed <= 0.05) {
        liveWindows[index] = false;
        element.classList.remove("is-live");
      }
    });

    const shown = (at: number | undefined) => at !== undefined && storyY >= at;

    lines.forEach((element, index) => {
      flag(
        element,
        "state",
        shown(STORY_VH.lines[index + 1])
          ? "past"
          : shown(STORY_VH.lines[index])
            ? "on"
            : null,
      );
    });

    if (
      storyPin &&
      story.rect &&
      story.rect.top < vh &&
      story.rect.bottom > 0
    ) {
      setStoryVars(
        during(STORY_VH.gather),
        smooth(during(STORY_VH.orbit)),
        storyRise,
        during(STORY_VH.with),
        during(STORY_VH.leave),
      );

      const lit = titleRect
        ? smooth(during(STORY_VH.light)) *
            (reach(storyCenter.x, storyCenter.y, vw, vh) + 4) >=
          Math.hypot(titleRect.width * 0.4, titleRect.bottom - storyCenter.y)
        : true;

      const titled = shown(STORY_VH.title) && lit;

      flag(storyPin, "waiting", shown(STORY_VH.waiting) ? "" : null);
      flag(storyPin, "title", titled ? "" : null);
      flag(storyPin, "sub", titled && shown(STORY_VH.sub) ? "" : null);
    }

    if (scenes.review) {
      setNumber(
        scenes.review,
        "--s",
        review.p >= 0.62 ? 2 : review.p >= 0.3 ? 1 : 0,
      );
    }

    if (navLabel) {
      const center = vh / 2;
      let act = 0;
      let flowLabel: string | undefined;

      const ordered: [number, { rect: DOMRect | null }, HTMLElement | null][] =
        [
          [0, hero, scenes.hero],
          [1, story, scenes.story],
          [3, app, scenes.app],
          [4, review, scenes.review],
          [5, more, scenes.more],
          [6, yours, scenes.yours],
          [7, cta, scenes.cta],
          [7, footer, scenes.footer],
        ];

      flows.forEach((element, index) => {
        const entry = flowed[index];

        if (entry) ordered.push([-1, entry, element]);
      });

      let top = Number.NEGATIVE_INFINITY;

      for (const [index, entry, element] of ordered) {
        if (!entry.rect || entry.rect.top > center || entry.rect.top < top) {
          continue;
        }

        top = entry.rect.top;
        act = index;
        flowLabel = index < 0 ? (element?.dataset.act ?? "") : undefined;
      }

      if (act === 1 && storyY > STORY_VH.act) act = 2;

      const label = flowLabel ?? labels[act] ?? "";

      if (navLabel.textContent !== label) navLabel.textContent = label;
    }

    if (productFrame) setNumber(productFrame, "--arrive", arrive);

    advanceCamera(climb, macVisible);

    onProductProgress?.(app.rect && app.rect.top <= 0 ? app.p : 0);

    pinnedRange = null;

    if (
      !phone &&
      !nav &&
      !onProductProgress &&
      scenes.app?.dataset.progress === "steps" &&
      app.rect &&
      hero.rect &&
      !moving &&
      to === KIND.frame &&
      t === 1
    ) {
      const y = window.scrollY;
      const top = y + app.rect.top;
      const travel = Math.max(0, app.rect.height - vh);
      const end = top + travel - IDLE_MARGIN * vh;

      if (travel > 0 && y >= top && y < end) {
        pinnedRange = {
          start: top,
          travel,
          end,
          heroIdleAfter: y + hero.rect.bottom + IDLE_MARGIN * vh,
          storyIdleBefore: story.rect
            ? y + story.rect.top - vh * (1 + IDLE_MARGIN)
            : null,
        };
      }
    }

    return {
      from,
      to,
      t,
      leg,
      s2,
      s5,
      layerRect,
      ctaHold: cta.p,
      morphing,
      footerE: footer.e,
      streamFade: streamRect
        ? clamp01((streamRect.top - NAV_HEIGHT - 24) / (vh * 0.25))
        : 0,
      toStage,
      fromStage,
      wiping: Boolean(current),
      vx,
      vy,
      vr,
      heroRect,
      storyRect,
      ctaRect,
      streamRect,
      place,
    };
  };

  const onScreen = (rect: DOMRect | undefined, margin = 0) =>
    Boolean(
      rect &&
      rect.bottom > -margin &&
      rect.top < view.h + margin &&
      rect.right > -margin &&
      rect.left < view.w + margin,
    );

  let state: ReturnType<typeof updateDom> | null = null;
  let lastScroll = -1;
  let lastWidth = 0;
  let lastHeight = 0;
  let still = 0;

  const schedule = () => {
    if (!raf && !document.hidden) raf = requestAnimationFrame(frame);
  };

  const frame = (now: number) => {
    raf = 0;

    if (document.hidden) return;
    const vw = viewport.w;
    const vh = viewport.h;
    const dt = Math.min(now - last, 64);
    last = now;
    const time = (now - startedAt) / 1000;
    const scrollY = window.scrollY;
    const settled = now - startedAt > INTRO_MS + SETTLE_MS;

    if (scrollY > 100) warmParticles();

    if (
      pinnedRange &&
      !layoutDirty &&
      settled &&
      !drawn &&
      scrollY >= pinnedRange.start &&
      scrollY < pinnedRange.end
    ) {
      const climb = 1 + (scrollY - pinnedRange.start) / pinnedRange.travel;
      advanceCamera(climb);
      flag(
        scenes.hero,
        "idle",
        scrollY >= pinnedRange.heroIdleAfter ? "" : null,
      );

      if (pinnedRange.storyIdleBefore !== null) {
        flag(
          scenes.story,
          "idle",
          scrollY <= pinnedRange.storyIdleBefore ? "" : null,
        );
      }

      if (macMoving) schedule();

      return;
    }

    still =
      scrollY === lastScroll && vw === lastWidth && vh === lastHeight
        ? still + 1
        : 0;

    if (
      !state ||
      layoutDirty ||
      macMoving ||
      !settled ||
      still < 3 ||
      still % REFRESH_FRAMES === 0
    ) {
      state = updateDom(vw, vh);
      lastScroll = scrollY;
      lastWidth = vw;
      lastHeight = vh;
    }

    const {
      from,
      to,
      t,
      leg,
      s2,
      s5,
      layerRect,
      ctaHold,
      footerE,
      streamFade,
      toStage,
      fromStage,
      wiping,
      vx,
      vy,
      vr,
      heroRect,
      storyRect,
      ctaRect,
      streamRect,
      place,
    } = state;

    if (!canvas) {
      if (macMoving || !settled || still < 3) schedule();

      return;
    }

    const follow = 1 - 0.9 ** (dt / 16.7);
    const pointerWanted = pointerTarget.inside && leg === 0 && t < 0.35 ? 1 : 0;
    pointer.on += (pointerWanted - pointer.on) * follow * 0.5;

    if (pointerTarget.inside) {
      pointer.x += (pointerTarget.x - pointer.x) * follow;
      pointer.y += (pointerTarget.y - pointer.y) * follow;
    }

    pointer.tilt +=
      ((pointerTarget.inside ? pointerTarget.x / vw : 0) - pointer.tilt) *
      follow *
      0.4;

    const seen = (kind: Kind) => {
      if (kind === KIND.markA) return onScreen(heroRect);

      if (kind === KIND.markB) return onScreen(storyRect);

      if (kind === KIND.windows) return onScreen(layerRect);

      if (kind === KIND.stream) return onScreen(streamRect, STREAM_MARGIN);

      if (kind === KIND.markC) return onScreen(ctaRect);

      return true;
    };

    let alpha = 1;

    if (to === KIND.frame) {
      alpha = ramp(t, ...MAC_DOTS) * (1 - ramp(t, 0.84, 0.16));
    } else if (from === KIND.field) alpha = clamp01((t - 0.03) / 0.35);
    else if (to === KIND.markC && t < 1) alpha = Math.max(streamFade, t);

    if ((t <= 0 && !seen(from)) || (t >= 1 && !seen(to))) alpha = 0;
    alpha *= 1 - ramp(footerE, 0, 0.7);

    flag(canvas, "empty", alpha <= 0 ? "" : null);

    if (alpha <= 0 && !drawn) {
      if (macMoving || !settled || still < 3) schedule();

      return;
    }

    const activeParticles = particles ?? (alpha > 0 ? ensureParticles() : null);

    if (!activeParticles) {
      if (macMoving || !settled || still < 3) schedule();

      return;
    }

    if (alpha > 0) placeCanvas(place);

    if (sizeParticles(activeParticles)) drawn = true;

    drawn = alpha > 0;

    const particleFrame: ParticleFrame = {
      from,
      to,
      t,
      time,
      intro: clamp01((now - startedAt - 200) / INTRO_MS),
      alpha,
      colIn: toneFgUnit(tones, toStage),
      colOut: toneFgUnit(tones, wiping ? fromStage : 0),
      veil: [vx - view.w / 2, view.h / 2 - vy, vr],
      markA: markFrom(
        heroRect,
        Math.sin(time * 0.35) * 0.2 + pointer.tilt * 0.5,
      ),
      markB: markFrom(storyRect, (1 - s2) * 1.5 + Math.sin(time * 0.3) * 0.1),
      markC: markFrom(
        ctaRect,
        (1 - s5) * -1.4 + ctaHold * 0.55 + Math.sin(time * 0.32) * 0.14,
      ),
      stream: streamRect
        ? [
            streamRect.left - view.w / 2,
            streamRect.right - view.w / 2,
            view.h / 2 - (streamRect.top + streamRect.height / 2),
            streamRect.height / 2,
          ]
        : [0, 0, 0, 0],
      windows: windowRects,
      quad,
      quadRadius: QUAD_RADIUS,
      pointer: [pointer.x, pointer.y],
      pointerOn: pointer.on,
    };

    activeParticles.render(particleFrame);

    if (drawn || macMoving || !settled || still < 3) schedule();
  };

  const refreshLayout = () => {
    handleResize();
    schedule();
  };

  const resize = new ResizeObserver(refreshLayout);

  const measured = new Set([
    root,
    nav,
    canvas,
    ...Object.values(scenes),
    ...flows,
    ...pins,
    ...windows,
    productPin,
    productFrame,
    productSurface,
  ]);

  for (const element of measured) {
    if (element) resize.observe(element);
  }

  const handleVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else {
      last = performance.now();
      refreshLayout();
    }
  };

  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  document.addEventListener("visibilitychange", handleVisibility);
  document.fonts.addEventListener("loadingdone", refreshLayout);

  const stopTheme = themed
    ? subscribeTheme(() => {
        tones = readTones(getComputedStyle(root));
        state = updateDom(viewport.w, viewport.h);
        schedule();
      })
    : () => {};

  schedule();

  return () => {
    if (particleWarmRic !== null) window.cancelIdleCallback?.(particleWarmRic);

    if (particleWarmTimer !== null) window.clearTimeout(particleWarmTimer);

    stopTheme();
    cancelAnimationFrame(raf);
    particles?.dispose();
    revealer.disconnect();
    warmer.disconnect();
    resize.disconnect();
    stopDiscs();
    clearMarks();
    window.removeEventListener("resize", handleResize);
    window.removeEventListener("resize", schedule);
    window.visualViewport?.removeEventListener("resize", handleResize);
    window.visualViewport?.removeEventListener("resize", schedule);
    window.removeEventListener("scroll", schedule);
    document.removeEventListener("visibilitychange", handleVisibility);
    document.fonts.removeEventListener("loadingdone", refreshLayout);
    window.removeEventListener("pointermove", handlePointer);
    document.documentElement.removeEventListener("pointerleave", handleLeave);
  };
}
