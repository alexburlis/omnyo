import { useLayoutEffect, useSyncExternalStore } from "react";
import { SheetDurationContext } from "@omnyo/shared-ui/responsive-overlay";
import { Scene } from "./scene";
import { changedKeys, decodeSettings, type SettingKey } from "./settings";
import "./preview.css";

function readFrame() {
  return window.frameElement?.getAttribute("data-design") ?? "";
}

function subscribe(update: () => void) {
  const frame = window.frameElement;
  const observer = new MutationObserver(update);

  if (frame)
    observer.observe(frame, {
      attributes: true,
      attributeFilter: ["data-design"],
    });

  return () => observer.disconnect();
}

const bindings: Partial<Record<SettingKey, string>> = {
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
  sheet: "--motion-duration-sheet",
  menuWidth: "--op-menu-width",
  menuPadding: "--op-menu-padding",
  rowPadding: "--op-row-padding",
  panelPadding: "--op-panel-padding",
};

export function Preview() {
  const snapshot = useSyncExternalStore(subscribe, readFrame);
  const [encoded, replay] = snapshot.split(":");
  const settings = decodeSettings(encoded);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const overrides = decodeSettings(encoded);
    const previous = new Map<string, string>();
    root.classList.add("op-scene");

    for (const key of changedKeys(overrides)) {
      const property = bindings[key];

      if (!property) continue;
      const value = overrides[key];
      const unit = property.startsWith("--motion-") ? "ms" : "px";
      previous.set(property, root.style.getPropertyValue(property));
      root.style.setProperty(
        property,
        typeof value === "number" ? value + unit : value,
      );
    }

    return () => {
      root.classList.remove("op-scene");

      for (const [property, value] of previous)
        root.style.setProperty(property, value);
    };
  }, [encoded]);

  return (
    <SheetDurationContext.Provider value={settings.sheet}>
      <Scene settings={settings} replay={Number(replay) || 0} />
    </SheetDurationContext.Provider>
  );
}
