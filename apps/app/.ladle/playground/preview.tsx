import { useLayoutEffect, useSyncExternalStore } from "react";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { SheetDurationContext } from "@omnyo/shared-ui/responsive-overlay";
import { GlassLens } from "@/components/ui/glass-lens";
import { ComposerTimingContext } from "@/components/promptbox/ComposerBannerStack";
import { Scene } from "./scene";
import { Notifications } from "./notifications";
import {
  composerSample,
  changedKeys,
  decodeSettings,
  toastSample,
  type SettingKey,
} from "./settings";
import styles from "./preview.css?inline";

let remoteDesign = "";

function readFrame() {
  return window.frameElement?.getAttribute("data-design") ?? remoteDesign;
}

function subscribe(update: () => void) {
  const frame = window.frameElement;

  if (!frame) {
    function receive(event: MessageEvent) {
      if (
        event.source !== window.parent ||
        event.data?.type !== "playground-design" ||
        typeof event.data.design !== "string" ||
        event.data.design.length > 2048
      )
        return;
      remoteDesign = event.data.design;
      update();
    }

    window.addEventListener("message", receive);
    window.parent.postMessage("playground-ready", "*");

    return () => window.removeEventListener("message", receive);
  }

  const observer = new MutationObserver(update);

  observer.observe(frame, {
    attributes: true,
    attributeFilter: ["data-design"],
  });

  return () => observer.disconnect();
}

const bindings: Partial<Record<SettingKey, string>> = {
  composerBlur: "--glass-composer-blur",
  composerOpacity: "--glass-composer-opacity",
  reflection: "--composer-reflection-strength",
  headerBlur: "--material-header-filter",
  menuBlur: "--glass-popover-blur",
  menuOpacity: "--glass-popover-opacity",
  toastBlur: "--glass-toast-blur",
  toastOpacity: "--glass-toast-opacity",
  sidebar: "--window-backdrop",
  canvas: "--material-onyx-canvas",
  ink: "--material-onyx-ink",
  panel: "--material-panel",
  popover: "--popover",
  accent: "--primary",
  spacing: "--spacing",
  radius: "--radius",
  floating: "--motion-duration-floating",
  dismiss: "--motion-duration-dismiss",
  toggle: "--motion-duration-toggle",
  expand: "--motion-duration-expand",
  collapse: "--motion-duration-collapse",
  sheet: "--motion-duration-sheet",
  menuWidth: "--op-menu-width",
  menuPadding: "--op-menu-padding",
  rowPadding: "--op-row-padding",
  panelPadding: "--op-panel-padding",
};

// INVARIANT: Only the prototype uses app tooltips. Keep the portal runtime out of the editor entry.
export function StandalonePreview() {
  return (
    <TooltipProvider>
      <Preview standalone />
    </TooltipProvider>
  );
}

export function Preview({ standalone = false }: { standalone?: boolean }) {
  const snapshot = useSyncExternalStore(subscribe, readFrame);

  const [
    encoded,
    replay,
    toast,
    toastReplay,
    glanceToggle,
    sidebarToggle,
    composer,
    layout,
  ] = snapshot.split(":");

  const settings = decodeSettings(encoded);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const overrides = decodeSettings(encoded);
    const previous = new Map<string, string>();
    root.classList.add("op-scene");
    const previousFinish = root.getAttribute("data-material-finish");

    root.dataset.materialFinish = overrides.glass ? "glass" : "matte";

    for (const key of changedKeys(overrides)) {
      const property = bindings[key];

      if (!property) continue;
      const value = overrides[key];

      const unit = property.startsWith("--motion-")
        ? "ms"
        : key === "reflection" ||
            key === "composerOpacity" ||
            key === "toastOpacity" ||
            key === "menuOpacity"
          ? "%"
          : "px";

      previous.set(property, root.style.getPropertyValue(property));
      root.style.setProperty(
        property,
        key === "headerBlur"
          ? `blur(${value}px)`
          : typeof value === "number"
            ? value + unit
            : value,
      );
    }

    return () => {
      root.classList.remove("op-scene");

      if (previousFinish === null) root.removeAttribute("data-material-finish");
      else root.setAttribute("data-material-finish", previousFinish);

      for (const [property, value] of previous)
        root.style.setProperty(property, value);
    };
  }, [encoded]);

  if (!snapshot && standalone && window !== window.parent) return null;

  return (
    <SheetDurationContext.Provider value={settings.sheet}>
      <style>{styles}</style>
      {settings.refraction === 1 && <GlassLens />}
      <ComposerTimingContext.Provider value={settings}>
        <Scene
          composer={composerSample(
            composer || new URLSearchParams(location.search).get("composer"),
          )}
          compactLayout={layout === "compact"}
          settings={settings}
          replay={Number(replay) || 0}
          glanceToggle={Number(glanceToggle) || 0}
          sidebarToggle={Number(sidebarToggle) || 0}
        />
      </ComposerTimingContext.Provider>
      {snapshot && (
        <Notifications
          standalone={standalone}
          demo={toastSample(toast)}
          replay={Number(toastReplay) || 0}
          duration={settings.toastDuration}
        />
      )}
    </SheetDurationContext.Provider>
  );
}
