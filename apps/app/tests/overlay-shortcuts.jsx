import {
  applyAppKeybindingOverrides,
  DEFAULT_APP_KEYBINDINGS,
  defaultAppSettings,
  defaultAppTheme,
  defaultExperiments,
  defaultFeatureFlags,
  isMacKeyboardPlatform,
} from "@omnyo/domain";
import { systemConfigQueryKey } from "../src/hooks/queries/query-keys";
import { appCommandTarget } from "../src/lib/app-command-targets";
import { appQueryClient } from "../src/lib/app-query-client";
import {
  assertClipDetected,
  assertReachable,
  settle,
} from "./overlay-interactions.mjs";

const overlay = () => document.querySelector("[data-app-shortcut-overlay]");

const sheet = () =>
  document.querySelector('[data-testid="app-shortcut-sheet"]');

const editor = () =>
  document.querySelector('[data-testid="app-shortcut-editor"]');

const collapsed = () =>
  Array.from(overlay()?.querySelectorAll("button") ?? []).find((button) =>
    /^Show all \d+ shortcuts$/u.test(button.textContent.trim()),
  );

function press(target, key, code = key) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code,
      bubbles: true,
      cancelable: true,
      metaKey: key === "/" && isMacKeyboardPlatform(navigator.platform),
      ctrlKey: key === "/" && !isMacKeyboardPlatform(navigator.platform),
    }),
  );
  target.dispatchEvent(
    new KeyboardEvent("keyup", { key, code, bubbles: true }),
  );
}

function assertGeometry(element, name, { panels = 0, actions = 0 } = {}) {
  if (
    !element?.checkVisibility({
      visibilityProperty: true,
      opacityProperty: true,
    })
  )
    throw new Error("Missing visible shortcut " + name);

  const sample = window.inspectGeometry(element);

  if (
    sample.issues.length ||
    !sample.texts ||
    sample.panels < panels ||
    sample.actions < actions
  )
    throw new Error("Invalid shortcut " + name + " " + JSON.stringify(sample));
}

export async function* shortcuts() {
  const configKey = systemConfigQueryKey();

  const configQuery = appQueryClient.getQueryCache().find({
    queryKey: configKey,
    exact: true,
  });

  if (!configQuery || overlay())
    throw new Error("Expected an idle shortcut overlay on the App route");

  await appQueryClient.cancelQueries({ queryKey: configKey, exact: true });
  const savedConfig = configQuery.state;
  const collapsedKey = "omnyo.shortcutOverlay.sheetCollapsed";
  const savedCollapsed = localStorage.getItem(collapsedKey);
  const previousFocus = document.activeElement;
  const opener = document.createElement("button");
  opener.type = "button";
  opener.textContent = "New chat";
  opener.style.cssText =
    "position:fixed;left:16px;top:12px;width:120px;height:32px";

  for (const [attribute, value] of Object.entries(
    appCommandTarget("thread.new"),
  )) {
    opener.setAttribute(attribute, value);
  }

  let activations = 0;
  opener.addEventListener("click", () => activations++);

  try {
    localStorage.removeItem(collapsedKey);
    appQueryClient.setQueryData(configKey, {
      commandDefaultsByProvider: {},
      serverAccess: {
        providers: [],
        defaultProviderId: "",
        effectiveUrl: null,
        urlSource: null,
      },
      generalSettings: defaultAppSettings,
      keybindings: applyAppKeybindingOverrides(DEFAULT_APP_KEYBINDINGS, []),
      defaultKeybindings: DEFAULT_APP_KEYBINDINGS,
      keybindingOverrides: [],
      experiments: defaultExperiments,
      performanceDiagnosticsAvailable: false,
      appearance: defaultAppTheme,
      customThemes: [],
      pluginThemes: [],
      featureFlags: defaultFeatureFlags,
      hostDaemonPort: null,
      localHelperPorts: [],
      serverUrl: location.origin,
      primaryHostId: null,
      primaryHostPlatform: null,
      voiceTranscriptionEnabled: false,
      dataDir: "",
    });
    document.body.appendChild(opener);
    await settle();
    assertReachable(opener);
    opener.focus();

    press(opener, "/", "Slash");
    await settle();
    const expanded = sheet();
    assertClipDetected(expanded);
    assertGeometry(expanded, "expanded sheet", { panels: 1, actions: 2 });

    const badge = overlay().querySelector(
      '[data-app-shortcut-badge="thread.new"]',
    );

    assertGeometry(badge, "badge");

    const last = Array.from(
      expanded.querySelectorAll("[data-app-shortcut-row]"),
    ).at(-1);

    last.scrollIntoView({ block: "nearest", behavior: "instant" });
    await settle();
    assertReachable(last);
    assertGeometry(expanded, "scrolled sheet", { panels: 1, actions: 2 });
    const hide = expanded.querySelector('[aria-label="Hide shortcut list"]');
    assertReachable(hide);
    assertReachable(
      expanded.querySelector('[aria-label="Close keyboard shortcuts"]'),
    );
    yield { label: "shortcut sheet and badges", browser: false, find: false };

    hide.click();
    await settle();
    const pill = collapsed();
    assertGeometry(pill, "collapsed control", { panels: 1, actions: 1 });
    assertReachable(pill);
    assertReachable(
      overlay().querySelector('[aria-label="Close keyboard shortcuts"]'),
    );

    if (sheet() || !badge.isConnected)
      throw new Error("Collapsing the shortcut sheet must retain its badges");
    yield { label: "collapsed shortcut control", browser: true, find: true };

    pill.click();
    await settle();
    const reopened = sheet();
    assertGeometry(reopened, "reopened sheet", { panels: 1, actions: 2 });

    const hideAgain = reopened.querySelector(
      '[aria-label="Hide shortcut list"]',
    );

    assertReachable(hideAgain);
    yield { label: "reopened shortcut sheet", browser: false, find: false };

    hideAgain.click();
    await settle();
    assertReachable(collapsed());
    yield { label: "collapsed before editing", browser: true, find: true };

    assertReachable(opener);
    opener.focus();
    const mac = isMacKeyboardPlatform(navigator.platform);

    const click = {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: mac,
      ctrlKey: !mac,
    };

    opener.dispatchEvent(
      new PointerEvent("pointerdown", {
        ...click,
        pointerType: "mouse",
      }),
    );
    opener.dispatchEvent(new MouseEvent("click", click));
    await settle();

    const panel = editor();
    assertGeometry(panel, "editor", { panels: 1, actions: 2 });
    const close = panel.querySelector('[aria-label="Close shortcut editor"]');
    assertReachable(close);

    const browserLeft = (innerWidth * 400) / 920;

    if (
      activations ||
      sheet() ||
      collapsed() ||
      panel.getBoundingClientRect().right > browserLeft ||
      document.activeElement !== panel
    )
      throw new Error(
        "Expected a focused shortcut editor disjoint from both native views",
      );

    press(panel, "Tab");

    if (document.activeElement !== close)
      throw new Error("Shortcut editor did not focus its close button");
    yield { label: "disjoint shortcut editor", browser: false, find: false };

    press(close, "Escape");
    await settle();
    const restoredPill = collapsed();
    assertGeometry(restoredPill, "restored collapsed control", {
      panels: 1,
      actions: 1,
    });
    assertReachable(restoredPill);

    if (editor() || document.activeElement !== opener)
      throw new Error("Escape did not close the editor and restore its opener");
    yield { label: "dismissed shortcut editor", browser: true, find: true };

    restoredPill.click();
    await settle();
    assertGeometry(sheet(), "sheet before Escape", { panels: 1, actions: 2 });
    yield {
      label: "shortcut sheet before Escape",
      browser: false,
      find: false,
    };

    press(opener, "Escape");
    await settle();

    if (overlay() || document.activeElement !== opener)
      throw new Error(
        "Escape did not release the shortcut sheet and its badges",
      );
    yield { label: "dismissed shortcut sheet", browser: true, find: true };
  } finally {
    const panel = editor();

    if (panel) {
      press(panel, "Escape");
      await settle();
    }

    if (overlay()) {
      press(opener, "Escape");
      await settle();
    }

    opener.remove();
    configQuery.setState(savedConfig);

    if (savedCollapsed === null) localStorage.removeItem(collapsedKey);
    else localStorage.setItem(collapsedKey, savedCollapsed);

    if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
      previousFocus.focus({ preventScroll: true });
  }
}
