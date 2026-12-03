import type { AnyRouter } from "@tanstack/react-router";

const EXCLUDED_PREFIXES = [
  "/api/",
  "/_serverFn",
  "/downloads/",
  "/releases/",
  "/assets/",
  "/w/",
  "/ox/",
] as const;

const EXCLUDED_EXACT = new Set(["/robots.txt", "/sitemap.xml", "/llms.txt"]);

const SPA_PREFIXES = [
  "/features/",
  "/guides/",
  "/compare/",
  "/explore/",
  "/workflows/",
] as const;

const SPA_EXACT = new Set([
  "/",
  "/features",
  "/explore",
  "/workflows",
  "/plugin-guide",
  "/privacy",
  "/terms",
  "/imprint",
  "/cookies",
  "/abuse",
]);

const FILE_EXTENSION_PATTERN = /\.[a-z0-9]{1,8}$/iu;

const MAX_IDLE_WARM = 5;

const IDLE_STAGGER_MS = 120;

export function isSpaPath(pathname: string): boolean {
  if (EXCLUDED_EXACT.has(pathname)) return false;

  if (EXCLUDED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return false;
  }

  if (pathname.includes("/file/") || pathname.endsWith("/text")) {
    return false;
  }

  if (FILE_EXTENSION_PATTERN.test(pathname)) {
    return false;
  }

  return (
    SPA_EXACT.has(pathname) ||
    SPA_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

export function resolveSpaTarget(
  anchor: HTMLAnchorElement,
  currentHref: string,
): string | null {
  const rawHref = anchor.getAttribute("href");

  if (!rawHref || rawHref.startsWith("#")) return null;

  if (anchor.hasAttribute("download") || anchor.hasAttribute("data-reload")) {
    return null;
  }

  if (anchor.target && anchor.target !== "_self") {
    return null;
  }

  if ((anchor.rel || "").toLowerCase().split(/\s+/u).includes("external")) {
    return null;
  }

  let url: URL;
  let current: URL;

  try {
    current = new URL(currentHref);
    url = new URL(anchor.href, current);
  } catch {
    return null;
  }

  if (url.origin !== current.origin) return null;

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  if (
    url.pathname === current.pathname &&
    url.search === current.search &&
    url.hash !== ""
  ) {
    return null;
  }

  if (!isSpaPath(url.pathname)) return null;

  return `${url.pathname}${url.search}${url.hash}`;
}

function hasHeadStyleLink(href: string): boolean {
  for (const link of document.head.querySelectorAll("link[href]")) {
    const rel = link.getAttribute("rel");

    if (
      (rel === "stylesheet" ||
        (rel === "preload" && link.getAttribute("as") === "style")) &&
      link.getAttribute("href") === href
    ) {
      return true;
    }
  }

  return false;
}

function preloadStylesFromMatches(
  matches: readonly { links?: unknown }[] | undefined,
  seen: Set<string>,
): void {
  if (!matches || typeof document === "undefined") return;

  for (const match of matches) {
    if (!Array.isArray(match.links)) continue;

    for (const entry of match.links) {
      if (typeof entry !== "object" || entry === null) continue;

      const rel = (entry as { rel?: unknown }).rel;
      const href = (entry as { href?: unknown }).href;

      if (rel !== "stylesheet" || typeof href !== "string" || href === "") {
        continue;
      }

      if (seen.has(href)) continue;
      seen.add(href);

      if (hasHeadStyleLink(href)) continue;

      const link = document.createElement("link");
      link.rel = "preload";
      link.as = "style";
      link.href = href;
      document.head.append(link);
    }
  }
}

function shouldSkipIdleWarm(): boolean {
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;

  if (!connection) return false;

  if (connection.saveData) return true;

  return (
    connection.effectiveType === "2g" ||
    connection.effectiveType === "slow-2g"
  );
}

export function installSpaNavigation(router: AnyRouter): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const preloadedRoutes = new Set<string>();
  const preloadedStylesheets = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const preloadTarget = (target: string) => {
    let routeKey = target;
    let pathname = target;

    try {
      const parsed = new URL(target, window.location.origin);
      pathname = parsed.pathname;
      routeKey = `${parsed.pathname}${parsed.search}`;
    } catch {
      return;
    }

    if (preloadedRoutes.has(routeKey)) return;
    preloadedRoutes.add(routeKey);

    if (preloadedRoutes.size > 200) {
      const oldest = preloadedRoutes.values().next().value;

      if (oldest !== undefined) preloadedRoutes.delete(oldest);
    }

    void router
      .preloadRoute({ to: pathname, href: target })
      .then((matches) => {
        preloadStylesFromMatches(matches, preloadedStylesheets);
      })
      .catch(() => {
        preloadedRoutes.delete(routeKey);
      });
  };

  const targetFromEvent = (eventTarget: EventTarget | null): string | null => {
    if (!(eventTarget instanceof Element)) return null;

    const anchor = eventTarget.closest<HTMLAnchorElement>("a[href]");

    if (!anchor) return null;

    return resolveSpaTarget(anchor, window.location.href);
  };

  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;

    const target = targetFromEvent(event.target);

    if (target !== null) preloadTarget(target);
  };

  const onFocusIn = (event: FocusEvent) => {
    const target = targetFromEvent(event.target);

    if (target !== null) preloadTarget(target);
  };

  const onTouchOrPointerDown = (event: Event) => {
    const target = targetFromEvent(event.target);

    if (target !== null) preloadTarget(target);
  };

  const onClick = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    if (!(event.target instanceof Element)) return;

    const anchor = event.target.closest<HTMLAnchorElement>("a[href]");

    if (!anchor) return;

    const target = resolveSpaTarget(anchor, window.location.href);

    if (target === null) return;

    let pathname = target;

    try {
      pathname = new URL(target, window.location.origin).pathname;
    } catch {
      return;
    }

    anchor.closest("details")?.removeAttribute("open");
    event.preventDefault();

    void router.navigate({ to: pathname, href: target }).catch(() => {
      window.location.assign(target);
    });
  };

  document.addEventListener("pointerover", onPointerOver);
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("touchstart", onTouchOrPointerDown, {
    passive: true,
  });
  document.addEventListener("pointerdown", onTouchOrPointerDown, {
    passive: true,
  });
  document.addEventListener("click", onClick);

  let idleId: number | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleIdleWarm = () => {
    if (shouldSkipIdleWarm()) return;

    const targets: string[] = [];
    const seenTargets = new Set<string>();

    const addCandidate = (candidate: string | null) => {
      if (!candidate) return;

      const parsed = new URL(candidate, window.location.origin);
      const key = `${parsed.pathname}${parsed.search}`;

      if (key === `${window.location.pathname}${window.location.search}`) {
        return;
      }

      if (seenTargets.has(key)) return;
      seenTargets.add(key);
      targets.push(key);
    };

    if (window.location.pathname !== "/") {
      addCandidate("/");
    }

    for (const anchor of document.querySelectorAll<HTMLAnchorElement>(
      "header.site-nav a[href]",
    )) {
      if (targets.length >= MAX_IDLE_WARM) break;

      addCandidate(resolveSpaTarget(anchor, window.location.href));
    }

    targets.slice(0, MAX_IDLE_WARM).forEach((target, index) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        preloadTarget(target);
      }, index * IDLE_STAGGER_MS);

      timers.add(timer);
    });
  };

  if (typeof window.requestIdleCallback === "function") {
    idleId = window.requestIdleCallback(scheduleIdleWarm, { timeout: 2500 });
  } else {
    fallbackTimer = setTimeout(scheduleIdleWarm, 1500);
  }

  return () => {
    document.removeEventListener("pointerover", onPointerOver);
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("touchstart", onTouchOrPointerDown);
    document.removeEventListener("pointerdown", onTouchOrPointerDown);
    document.removeEventListener("click", onClick);

    if (idleId !== null && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(idleId);
    }

    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
    }

    for (const timer of timers) {
      clearTimeout(timer);
    }

    timers.clear();
  };
}
