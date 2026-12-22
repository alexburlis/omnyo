import { useEffect } from "react";
import { getNativeShell } from "@/lib/native-shell";

type AppShellElement = HTMLDivElement;

export const SHELL_SAFE_AREA_BOTTOM_PROPERTY = "--omnyo-safe-area-bottom";

export const KEYBOARD_DURATION_PROPERTY = "--omnyo-keyboard-duration";

export const KEYBOARD_BASELINE_HEIGHT_PROPERTY =
  "--omnyo-keyboard-baseline-height";

export const KEYBOARD_BASELINE_SAFE_BOTTOM_PROPERTY =
  "--omnyo-keyboard-baseline-safe-bottom";

export const KEYBOARD_OPEN_MIN_SHRINK_PX = 80;

export const KEYBOARD_CLOSE_FALLBACK_MS = 450;

const IOS_VIEWPORT_STABLE_MS = 300;

const IOS_VIEWPORT_MAX_SETTLE_MS = 1_500;

const MIN_KEYBOARD_TRANSITION_MS = 120;

const MAX_KEYBOARD_TRANSITION_MS = 400;

type KeyboardTarget = "composer" | "other";

interface KeyboardBaseline {
  baselineHeight: number;
  baselineWidth: number;
  baselineEffectiveSafeBottom: string;
}

type KeyboardState =
  | { kind: "closed" }
  | ({ kind: "armed"; target: KeyboardTarget } & KeyboardBaseline)
  | ({
      kind: "opening";
      target: KeyboardTarget;
      durationMs: number | null;
    } & KeyboardBaseline)
  | ({ kind: "open"; target: KeyboardTarget } & KeyboardBaseline)
  | ({
      kind: "closing";
      target: KeyboardTarget;
      durationMs: number | null;
    } & KeyboardBaseline);

function readEffectiveSafeBottom(root: HTMLElement): string {
  try {
    return window
      .getComputedStyle(root)
      .getPropertyValue("--omnyo-effective-safe-bottom")
      .trim();
  } catch {
    return "";
  }
}

interface ViewportGeometry {
  layoutHeight: number;
  height: number;
  offsetTop: number;
  scrollY: number;
  scale: number;
}

function sameGeometry(a: ViewportGeometry, b: ViewportGeometry) {
  return (
    a.layoutHeight === b.layoutHeight &&
    a.height === b.height &&
    a.offsetTop === b.offsetTop &&
    a.scrollY === b.scrollY &&
    a.scale === b.scale
  );
}

export function isKeyboardFocusTarget(
  target: EventTarget | null,
): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement)
  );
}

function classifyKeyboardTarget(
  target: EventTarget | null,
  shell: HTMLElement,
): KeyboardTarget | null {
  if (!isKeyboardFocusTarget(target)) return null;

  if (
    target.closest(
      '[data-app-composer-role="primary"] [data-follow-up-composer]',
    ) !== null &&
    shell.querySelector("[data-chat-header]") !== null &&
    shell.querySelector(
      '[data-app-composer-role="primary"] [data-composer-prompt-visible]',
    ) !== null
  ) {
    return "composer";
  }

  return "other";
}

function clampKeyboardDuration(durationMs: number): string {
  return `${Math.min(
    MAX_KEYBOARD_TRANSITION_MS,
    Math.max(MIN_KEYBOARD_TRANSITION_MS, Math.round(durationMs)),
  )}ms`;
}

export type VisualViewportShellLayout = "compact" | "framed";

export function useMobileVisualViewportHeight(
  shell: AppShellElement | null,
  enabled: boolean,
  settleIOSViewport: boolean,
  layout: VisualViewportShellLayout,
) {
  useEffect(() => {
    const visualViewport = window.visualViewport;

    if (!shell || !enabled || !visualViewport) return;
    const framed = layout === "framed";
    const viewportStyleRoot = shell.ownerDocument.body;

    const shellHeightRoot = framed
      ? shell.ownerDocument.documentElement
      : viewportStyleRoot;

    const nativeShell = getNativeShell();
    const listensToNativeKeyboard = nativeShell?.has("keyboard") === true;

    let animationFrame: number | null = null;
    let appliedOverride: { top: number; height: number } | null = null;
    let shellContainingBlockHeight = 0;
    let shellContainingBlockHeightStale = true;
    let keyboardState: KeyboardState = { kind: "closed" };
    let nativeKeyboardOpen = false;
    let appliedKeyboardTarget: KeyboardTarget | null = null;
    let appliedKeyboardDuration: string | null = null;
    let appliedBaselineHeight: string | null = null;
    let appliedBaselineHeightPx: number | null = null;
    let appliedBaselineSafeBottom: string | null = null;
    let baselineFrozen = false;
    let closeFallbackTimer: number | null = null;

    let settling: {
      deadline: number;
      stableSince: number;
      geometry: ViewportGeometry;
    } | null = null;

    const clearCloseFallbackTimer = () => {
      if (closeFallbackTimer === null) return;
      window.clearTimeout(closeFallbackTimer);
      closeFallbackTimer = null;
    };

    const currentBaseline = (): KeyboardBaseline =>
      keyboardState.kind !== "closed"
        ? {
            baselineHeight: keyboardState.baselineHeight,
            baselineWidth: keyboardState.baselineWidth,
            baselineEffectiveSafeBottom:
              keyboardState.baselineEffectiveSafeBottom,
          }
        : {
            baselineHeight: visualViewport.height,
            baselineWidth: visualViewport.width,
            baselineEffectiveSafeBottom:
              readEffectiveSafeBottom(viewportStyleRoot),
          };

    const clearKeyboardDuration = () => {
      if (appliedKeyboardDuration === null) return;
      appliedKeyboardDuration = null;
      viewportStyleRoot.style.removeProperty(KEYBOARD_DURATION_PROPERTY);
    };

    const syncKeyboardDom = (forceClearBaseline = false) => {
      const stillBelowBaseline =
        !forceClearBaseline &&
        baselineFrozen &&
        appliedBaselineHeightPx !== null &&
        visualViewport.height < appliedBaselineHeightPx - 1;

      const shouldFreezeBaseline =
        keyboardState.kind !== "closed" || stillBelowBaseline;

      if (shouldFreezeBaseline) {
        if (!baselineFrozen) {
          viewportStyleRoot.setAttribute("data-software-keyboard-baseline", "");
          baselineFrozen = true;
        }

        if (keyboardState.kind !== "closed") {
          const roundedBaseline = Math.round(keyboardState.baselineHeight);
          const nextBaselineHeight = `${roundedBaseline}px`;
          appliedBaselineHeightPx = roundedBaseline;

          if (appliedBaselineHeight !== nextBaselineHeight) {
            viewportStyleRoot.style.setProperty(
              KEYBOARD_BASELINE_HEIGHT_PROPERTY,
              nextBaselineHeight,
            );
            appliedBaselineHeight = nextBaselineHeight;
          }

          const nextBaselineSafeBottom =
            keyboardState.baselineEffectiveSafeBottom;

          if (
            nextBaselineSafeBottom !== "" &&
            appliedBaselineSafeBottom !== nextBaselineSafeBottom
          ) {
            viewportStyleRoot.style.setProperty(
              KEYBOARD_BASELINE_SAFE_BOTTOM_PROPERTY,
              nextBaselineSafeBottom,
            );
            appliedBaselineSafeBottom = nextBaselineSafeBottom;
          } else if (
            nextBaselineSafeBottom === "" &&
            appliedBaselineSafeBottom !== null
          ) {
            appliedBaselineSafeBottom = null;
            viewportStyleRoot.style.removeProperty(
              KEYBOARD_BASELINE_SAFE_BOTTOM_PROPERTY,
            );
          }
        }
      } else if (baselineFrozen) {
        baselineFrozen = false;
        appliedBaselineHeightPx = null;
        viewportStyleRoot.removeAttribute("data-software-keyboard-baseline");

        if (appliedBaselineHeight !== null) {
          appliedBaselineHeight = null;
          viewportStyleRoot.style.removeProperty(
            KEYBOARD_BASELINE_HEIGHT_PROPERTY,
          );
        }

        if (appliedBaselineSafeBottom !== null) {
          appliedBaselineSafeBottom = null;
          viewportStyleRoot.style.removeProperty(
            KEYBOARD_BASELINE_SAFE_BOTTOM_PROPERTY,
          );
        }
      }

      if (
        keyboardState.kind === "opening" ||
        keyboardState.kind === "open" ||
        keyboardState.kind === "closing"
      ) {
        if (appliedKeyboardTarget !== keyboardState.target) {
          viewportStyleRoot.setAttribute(
            "data-software-keyboard",
            keyboardState.target,
          );

          if (appliedKeyboardTarget === null) {
            viewportStyleRoot.style.setProperty(
              SHELL_SAFE_AREA_BOTTOM_PROPERTY,
              "0px",
            );
          }

          appliedKeyboardTarget = keyboardState.target;
        }

        if (
          (keyboardState.kind === "opening" ||
            keyboardState.kind === "closing") &&
          keyboardState.durationMs !== null &&
          keyboardState.durationMs > 0
        ) {
          const nextDuration = clampKeyboardDuration(keyboardState.durationMs);

          if (appliedKeyboardDuration !== nextDuration) {
            viewportStyleRoot.style.setProperty(
              KEYBOARD_DURATION_PROPERTY,
              nextDuration,
            );
            appliedKeyboardDuration = nextDuration;
          }
        }

        return;
      }

      if (appliedKeyboardTarget !== null) {
        appliedKeyboardTarget = null;
        viewportStyleRoot.removeAttribute("data-software-keyboard");
        viewportStyleRoot.style.removeProperty(SHELL_SAFE_AREA_BOTTOM_PROPERTY);
      }
    };

    const setKeyboardState = (
      next: KeyboardState,
      forceClearBaseline = false,
    ) => {
      keyboardState = next;

      if (next.kind !== "closing") {
        clearCloseFallbackTimer();
      }

      syncKeyboardDom(forceClearBaseline);
    };

    const scheduleCloseFallback = (delayMs: number) => {
      clearCloseFallbackTimer();
      closeFallbackTimer = window.setTimeout(() => {
        closeFallbackTimer = null;

        if (keyboardState.kind !== "closing") return;
        setKeyboardState({ kind: "closed" }, true);
        scheduleContainingBlockUpdate();
      }, delayMs);
    };

    const clearViewportOverride = () => {
      if (appliedOverride === null) return;
      appliedOverride = null;
      shell.style.removeProperty("top");
      shell.style.removeProperty("height");
      shellHeightRoot.style.removeProperty("--omnyo-shell-height");
    };

    const reconcile = (): ViewportGeometry => {
      if (shellContainingBlockHeightStale) {
        shellContainingBlockHeight = shellHeightRoot.clientHeight;
        shellContainingBlockHeightStale = false;
      }

      const viewportHeight = visualViewport.height;

      const geometry = {
        layoutHeight: shellContainingBlockHeight,
        height: Math.round(viewportHeight),
        offsetTop: visualViewport.offsetTop,
        scrollY: window.scrollY,
        scale: visualViewport.scale,
      };

      const editorFocused = isKeyboardFocusTarget(document.activeElement);

      if (
        keyboardState.kind !== "closed" &&
        Math.abs(visualViewport.width - keyboardState.baselineWidth) > 1
      ) {
        const nextBaselineHeight =
          shellContainingBlockHeight > 0
            ? Math.max(shellContainingBlockHeight, viewportHeight)
            : viewportHeight;

        const nextBaseline: KeyboardBaseline = {
          baselineHeight: nextBaselineHeight,
          baselineWidth: visualViewport.width,
          baselineEffectiveSafeBottom:
            keyboardState.baselineEffectiveSafeBottom,
        };

        if (
          !nativeKeyboardOpen &&
          nextBaselineHeight - viewportHeight < KEYBOARD_OPEN_MIN_SHRINK_PX
        ) {
          setKeyboardState(
            editorFocused
              ? {
                  kind: "armed",
                  ...nextBaseline,
                  target: keyboardState.target,
                }
              : { kind: "closed" },
            !editorFocused,
          );
        } else {
          setKeyboardState({ ...keyboardState, ...nextBaseline });
        }
      }

      const heightMismatch =
        Math.abs(geometry.layoutHeight - geometry.height) > 1;

      const compensatePan =
        (geometry.offsetTop > 1 || geometry.scrollY > 0) &&
        (!settleIOSViewport || editorFocused || heightMismatch);

      const shrunk =
        keyboardState.kind !== "closed" &&
        keyboardState.baselineHeight - viewportHeight >=
          KEYBOARD_OPEN_MIN_SHRINK_PX;

      if (keyboardState.kind === "armed" && editorFocused && shrunk) {
        setKeyboardState({
          kind: "open",
          baselineHeight: keyboardState.baselineHeight,
          baselineWidth: keyboardState.baselineWidth,
          baselineEffectiveSafeBottom:
            keyboardState.baselineEffectiveSafeBottom,
          target: keyboardState.target,
        });
      } else if (
        keyboardState.kind === "open" &&
        !shrunk &&
        !nativeKeyboardOpen
      ) {
        if (editorFocused) {
          setKeyboardState({
            kind: "armed",
            baselineHeight: viewportHeight,
            baselineWidth: visualViewport.width,
            baselineEffectiveSafeBottom:
              keyboardState.baselineEffectiveSafeBottom,
            target: keyboardState.target,
          });
        } else {
          setKeyboardState({ kind: "closed" });
        }
      } else if (
        keyboardState.kind === "closing" &&
        !shrunk &&
        !nativeKeyboardOpen
      ) {
        setKeyboardState({ kind: "closed" });
      }

      if (baselineFrozen && keyboardState.kind === "closed") {
        syncKeyboardDom();
      }

      if (geometry.scale !== 1 || (!heightMismatch && !compensatePan)) {
        clearViewportOverride();

        return geometry;
      }

      if (compensatePan && (!settleIOSViewport || geometry.scrollY > 0)) {
        window.scrollTo(0, 0);
      }

      const shellTop = Math.round(window.scrollY + visualViewport.offsetTop);
      const topChanged = appliedOverride?.top !== shellTop;
      const heightChanged = appliedOverride?.height !== geometry.height;

      if (!topChanged && !heightChanged) {
        return geometry;
      }

      appliedOverride = { top: shellTop, height: geometry.height };

      if (!framed) {
        if (topChanged) shell.style.top = `${shellTop}px`;

        if (heightChanged) shell.style.height = `${geometry.height}px`;
      }

      if (heightChanged) {
        shellHeightRoot.style.setProperty(
          "--omnyo-shell-height",
          `${geometry.height}px`,
        );
      }

      return geometry;
    };

    const updateHeight = () => {
      animationFrame = null;
      const geometry = reconcile();

      if (settling === null) return;

      const now = performance.now();

      if (!sameGeometry(settling.geometry, geometry)) {
        settling.geometry = geometry;
        settling.stableSince = now;
      }

      const stillKeyboardSized =
        geometry.scale === 1 &&
        geometry.layoutHeight - geometry.height >= KEYBOARD_OPEN_MIN_SHRINK_PX;

      if (
        now < settling.deadline &&
        (stillKeyboardSized ||
          now - settling.stableSince < IOS_VIEWPORT_STABLE_MS)
      ) {
        animationFrame = window.requestAnimationFrame(updateHeight);
      } else {
        settling = null;
      }
    };

    const scheduleUpdate = () => {
      if (settleIOSViewport && settling === null) {
        const geometry = reconcile();
        const now = performance.now();
        settling = {
          deadline: now + IOS_VIEWPORT_MAX_SETTLE_MS,
          stableSince: now,
          geometry,
        };
      }

      animationFrame ??= window.requestAnimationFrame(updateHeight);
    };

    function scheduleContainingBlockUpdate() {
      shellContainingBlockHeightStale = true;
      scheduleUpdate();
    }

    const handleVisualViewportScroll = () => {
      if (
        !settleIOSViewport &&
        appliedOverride === null &&
        !isKeyboardFocusTarget(document.activeElement)
      ) {
        return;
      }

      scheduleUpdate();
    };

    const handleFocusOut = (event: FocusEvent) => {
      if (!isKeyboardFocusTarget(event.target)) return;

      if (isKeyboardFocusTarget(event.relatedTarget)) return;

      if (keyboardState.kind === "armed") {
        setKeyboardState({ kind: "closed" });
      } else if (
        keyboardState.kind === "opening" ||
        keyboardState.kind === "open"
      ) {
        const shrunk =
          keyboardState.baselineHeight - visualViewport.height >=
          KEYBOARD_OPEN_MIN_SHRINK_PX;

        if (!shrunk && !nativeKeyboardOpen) {
          setKeyboardState({ kind: "closed" });
        } else {
          setKeyboardState({
            kind: "closing",
            baselineHeight: keyboardState.baselineHeight,
            baselineWidth: keyboardState.baselineWidth,
            baselineEffectiveSafeBottom:
              keyboardState.baselineEffectiveSafeBottom,
            target: keyboardState.target,
            durationMs: null,
          });
          scheduleCloseFallback(KEYBOARD_CLOSE_FALLBACK_MS);
        }
      }

      if (settleIOSViewport) {
        settling = null;
        scheduleContainingBlockUpdate();
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      const target = classifyKeyboardTarget(event.target, shell);

      if (target === null) return;

      switch (keyboardState.kind) {
        case "closed":
          setKeyboardState({
            kind: "armed",
            ...currentBaseline(),
            target,
          });
          break;
        case "armed":
          setKeyboardState({
            kind: "armed",
            baselineHeight: keyboardState.baselineHeight,
            baselineWidth: keyboardState.baselineWidth,
            baselineEffectiveSafeBottom:
              keyboardState.baselineEffectiveSafeBottom,
            target,
          });
          break;
        case "opening":
        case "open":
        case "closing":
          setKeyboardState({
            kind: "open",
            baselineHeight: keyboardState.baselineHeight,
            baselineWidth: keyboardState.baselineWidth,
            baselineEffectiveSafeBottom:
              keyboardState.baselineEffectiveSafeBottom,
            target,
          });
          break;
      }

      scheduleContainingBlockUpdate();
    };

    const unsubscribeNative = listensToNativeKeyboard
      ? nativeShell.subscribe((event) => {
          if (event.type !== "keyboard") return;

          if (event.phase === "will-show") {
            if (event.height < KEYBOARD_OPEN_MIN_SHRINK_PX) return;
            nativeKeyboardOpen = true;

            const target =
              classifyKeyboardTarget(document.activeElement, shell) ??
              (keyboardState.kind !== "closed"
                ? keyboardState.target
                : "other");

            setKeyboardState({
              kind: "opening",
              ...currentBaseline(),
              target,
              durationMs: event.durationMs,
            });
            scheduleUpdate();

            return;
          }

          if (event.phase === "did-show") {
            if (event.height < KEYBOARD_OPEN_MIN_SHRINK_PX) {
              nativeKeyboardOpen = false;

              if (
                keyboardState.kind === "opening" ||
                keyboardState.kind === "open"
              ) {
                if (isKeyboardFocusTarget(document.activeElement)) {
                  setKeyboardState({
                    kind: "armed",
                    baselineHeight: keyboardState.baselineHeight,
                    baselineWidth: keyboardState.baselineWidth,
                    baselineEffectiveSafeBottom:
                      keyboardState.baselineEffectiveSafeBottom,
                    target: keyboardState.target,
                  });
                } else {
                  setKeyboardState({ kind: "closed" });
                }
              }

              return;
            }

            nativeKeyboardOpen = true;

            const target =
              classifyKeyboardTarget(document.activeElement, shell) ??
              (keyboardState.kind !== "closed"
                ? keyboardState.target
                : "other");

            setKeyboardState({
              kind: "open",
              ...currentBaseline(),
              target,
            });

            return;
          }

          if (event.phase === "will-hide") {
            nativeKeyboardOpen = false;

            if (
              keyboardState.kind === "opening" ||
              keyboardState.kind === "open" ||
              keyboardState.kind === "closing"
            ) {
              setKeyboardState({
                kind: "closing",
                baselineHeight: keyboardState.baselineHeight,
                baselineWidth: keyboardState.baselineWidth,
                baselineEffectiveSafeBottom:
                  keyboardState.baselineEffectiveSafeBottom,
                target: keyboardState.target,
                durationMs: event.durationMs,
              });
              scheduleCloseFallback(
                Math.max(KEYBOARD_CLOSE_FALLBACK_MS, event.durationMs + 200),
              );
              scheduleContainingBlockUpdate();
            }

            return;
          }

          nativeKeyboardOpen = false;
          setKeyboardState({ kind: "closed" });
          scheduleContainingBlockUpdate();
        })
      : undefined;

    let resizeObserver: ResizeObserver | null = null;

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleContainingBlockUpdate);
      resizeObserver.observe(shellHeightRoot);
    }

    if (settleIOSViewport) {
      scheduleUpdate();
      window.addEventListener("pageshow", scheduleContainingBlockUpdate);
      document.addEventListener(
        "visibilitychange",
        scheduleContainingBlockUpdate,
      );
    } else {
      reconcile();
    }

    visualViewport.addEventListener("resize", scheduleUpdate);
    visualViewport.addEventListener("scroll", handleVisualViewportScroll);
    window.addEventListener("resize", scheduleContainingBlockUpdate);
    window.addEventListener("orientationchange", scheduleContainingBlockUpdate);
    document.addEventListener("focusout", handleFocusOut);
    document.addEventListener("focusin", handleFocusIn);

    return () => {
      unsubscribeNative?.();
      clearCloseFallbackTimer();
      resizeObserver?.disconnect();
      visualViewport.removeEventListener("resize", scheduleUpdate);
      visualViewport.removeEventListener("scroll", handleVisualViewportScroll);
      window.removeEventListener("resize", scheduleContainingBlockUpdate);
      window.removeEventListener(
        "orientationchange",
        scheduleContainingBlockUpdate,
      );
      window.removeEventListener("pageshow", scheduleContainingBlockUpdate);
      document.removeEventListener(
        "visibilitychange",
        scheduleContainingBlockUpdate,
      );
      document.removeEventListener("focusout", handleFocusOut);
      document.removeEventListener("focusin", handleFocusIn);

      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
      }

      setKeyboardState({ kind: "closed" }, true);
      clearKeyboardDuration();
      clearViewportOverride();
    };
  }, [enabled, layout, settleIOSViewport, shell]);
}
