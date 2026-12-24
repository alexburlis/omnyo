// @vitest-environment jsdom
import { expect, it } from "vitest";
import {
  FRAME_HEIGHT_BEFORE_FIRST_REPORT,
  FRAME_MAX_HEIGHT,
  FRAME_MIN_HEIGHT,
  FRAME_THEME_TOKENS,
  clampFrameHeight,
  frameContentSecurityPolicy,
  frameDocument,
  frameHeight,
  frameResult,
  frameTheme,
  frameThemeMessage,
  frameThemesEqual,
  readFrameContentHeight,
  readFrameContentWidth,
  readFrameLinkRequest,
  readFrameScrollInput,
} from "./frame";

const theme = frameTheme("dark", (token) =>
  token === "--chat-background" ? " oklch(0.2 0 0) " : `value-of(${token})`,
);

const options = {
  theme,
  baseHref: "http://omnyo.test/api/v1/files/charts/a.html",
};

it("reads every variable from an app token and adds the chart series", () => {
  expect(theme.appearance).toBe("dark");
  expect(theme.variables["--background"]).toBe("oklch(0.2 0 0)");
  expect(theme.variables["--brand"]).toBe("value-of(--timeline-accent)");
  expect(theme.variables["--chart-1"]).toBe("value-of(--timeline-accent)");
  expect(theme.variables["--chart-6"]).toMatch(/^#[0-9a-f]{6}$/);
  expect(Object.keys(theme.variables)).toHaveLength(
    FRAME_THEME_TOKENS.length + 5,
  );
  const missing = frameTheme("light", () => "");
  expect(Object.keys(missing.variables)).toHaveLength(5);
  expect(frameThemesEqual(theme, { ...theme })).toBe(true);
  expect(frameThemesEqual(theme, missing)).toBe(false);
});

it("uses the chat surface for drawn details and lets the host paint the page", () => {
  const tokens: Record<string, string> = {
    "--background": "#17181d",
    "--chat-background": "#0e1014",
  };

  const readToken = (name: string) => tokens[name] ?? "";
  const themed = frameTheme("dark", readToken);

  expect(themed.variables["--background"]).toBe("#0e1014");
  expect(frameTheme("light", readToken).variables["--background"]).toBe(
    "#17181d",
  );

  const document = new DOMParser().parseFromString(
    frameDocument("<p>Diagram</p>", { theme: themed }),
    "text/html",
  );

  expect(document.querySelector("#omnyo-theme")?.textContent).not.toContain(
    "background:var(--background)",
  );

  const fallback = frameTheme("dark", (name) =>
    name === "--background" ? "#17181d" : "",
  );

  expect(fallback.variables["--background"]).toBe("#17181d");
});

it("puts the policy, the base URL, the theme and the bootstrap right after the doctype", () => {
  const page =
    "<!doctype html><html lang=en><head><title>t</title><style>:root{--x:1}</style></head><body>hi</body></html>";

  const framed = frameDocument(page, options);
  const policy = framed.indexOf('<meta http-equiv="Content-Security-Policy"');

  const base = framed.indexOf(
    '<base href="http://omnyo.test/api/v1/files/charts/a.html">',
  );

  const themeStyle = framed.indexOf('<style id="omnyo-theme">');
  const script = framed.indexOf('<script id="omnyo-bootstrap"');
  const own = framed.indexOf("<style>:root{--x:1}</style>");
  expect(policy).toBe("<!doctype html>".length);
  expect(base).toBeGreaterThan(policy);
  expect(themeStyle).toBeGreaterThan(base);
  expect(script).toBeGreaterThan(themeStyle);
  expect(own).toBeGreaterThan(script);
  expect(framed).toContain(
    ":root{color-scheme:dark;--background:oklch(0.2 0 0);",
  );
  expect(
    framed.endsWith(
      "<html lang=en><head><title>t</title><style>:root{--x:1}</style></head><body>hi</body></html>",
    ),
  ).toBe(true);

  const parsed = new DOMParser().parseFromString(framed, "text/html");
  expect(parsed.documentElement.getAttribute("lang")).toBe("en");
  expect(parsed.head.firstElementChild?.getAttribute("http-equiv")).toBe(
    "Content-Security-Policy",
  );
  expect(parsed.title).toBe("t");
  expect(parsed.body.textContent).toBe("hi");
});

it("always puts the policy first, whatever comes before the page's own doctype", () => {
  const theme = { theme: options.theme };
  expect(frameDocument("<p>hi</p>", theme)).toMatch(
    /^<!doctype html><meta http-equiv="Content-Security-Policy"[^>]*><style id="omnyo-theme">.*<\/script><p>hi<\/p>$/s,
  );
  expect(frameDocument("<p>hi</p>", theme)).not.toContain("<base");

  const pages = [
    "<!doctype html><html lang=en><body>x</body></html>",
    "<!-- note -->\n<!DOCTYPE html>\n<p>x</p>",
    "\uFEFF<!doctype html><p>x</p>",
    "\u00A0<!doctype html><p>x</p>",
    "<!--><script>window.early=1</script><!doctype html><p>x</p>",
    "<!-- a --!><script>window.early=1</script><!-- b --><!doctype html><p>x</p>",
    "<!-- <head> --><template><head></head></template><main>x</main>",
    '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN"><p>x</p>',
  ];

  for (const page of pages) {
    const parsed = new DOMParser().parseFromString(
      frameDocument(page, theme),
      "text/html",
    );

    expect(parsed.compatMode, page).toBe("CSS1Compat");
    expect(
      parsed.head.firstElementChild?.getAttribute("http-equiv"),
      page,
    ).toBe("Content-Security-Policy");
    expect(parsed.head.querySelector("#omnyo-theme"), page).not.toBeNull();
    expect(parsed.querySelector("script")?.textContent, page).toContain(
      "omnyo-theme",
    );
    expect(parsed.body.textContent, page).toContain("x");
  }
});

it("allows https and embedded data: subresources but no requests, frames or forms", () => {
  const directives = new Map(
    frameContentSecurityPolicy()
      .split("; ")
      .map((directive) => {
        const [name = "", ...values] = directive.split(" ");

        return [name, values.join(" ")] as const;
      }),
  );

  expect(directives.get("default-src")).toBe("'none'");
  expect(directives.get("script-src")).toBe(
    "'unsafe-inline' 'unsafe-eval' data: blob: https:",
  );
  expect(directives.get("style-src")).toBe("'unsafe-inline' data: https:");
  expect(directives.get("img-src")).toBe("data: blob: https:");
  expect(directives.get("font-src")).toBe("data: https:");
  expect(directives.get("media-src")).toBe("data: blob: https:");
  expect(directives.get("base-uri")).toBe("'none'");
  expect(directives.get("form-action")).toBe("'none'");
  expect(directives.has("connect-src")).toBe(false);
  expect(directives.has("frame-src")).toBe(false);

  expect(frameContentSecurityPolicy("http://localhost:3000")).toContain(
    "img-src data: blob: https: http://localhost:3000;",
  );
  expect(frameContentSecurityPolicy("http://localhost:3000")).toContain(
    "base-uri http://localhost:3000;",
  );
  expect(frameContentSecurityPolicy("https://a.test; script-src *")).toBe(
    frameContentSecurityPolicy(),
  );
});

it("keeps a theme value from closing the style element", () => {
  const hostile = {
    appearance: "light" as const,
    variables: { "--background": "red;}</style><script>alert(1)</script>" },
  };

  const framed = frameDocument("<p>x</p>", { ...options, theme: hostile });

  expect(framed).not.toContain("alert(1)</script>");
  expect(
    new DOMParser().parseFromString(framed, "text/html").scripts,
  ).toHaveLength(1);
});

it("fits the frame to the page, under the agent's cap", () => {
  const none = {
    requested: null,
    contentHeight: undefined,
    remembered: undefined,
  };

  expect(frameHeight(none)).toBe(FRAME_HEIGHT_BEFORE_FIRST_REPORT);
  expect(frameHeight({ ...none, requested: 480 })).toBe(480);
  expect(frameHeight({ ...none, remembered: 600 })).toBe(600);
  expect(frameHeight({ ...none, contentHeight: 912.4 })).toBe(912);
  expect(frameHeight({ ...none, contentHeight: 300, remembered: 600 })).toBe(
    300,
  );
  expect(frameHeight({ ...none, requested: 480, contentHeight: 300 })).toBe(
    300,
  );
  expect(frameHeight({ ...none, requested: 480, contentHeight: 900 })).toBe(
    480,
  );
  expect(frameHeight({ ...none, contentHeight: 12 })).toBe(FRAME_MIN_HEIGHT);
  expect(frameHeight({ ...none, contentHeight: 9000 })).toBe(FRAME_MAX_HEIGHT);
});

it("reads a page's messages and ignores anything else", () => {
  const size = (height: unknown) => ({
    jsonrpc: "2.0",
    method: "ui/notifications/size-changed",
    params: { height },
  });

  expect(readFrameContentHeight(size(420))).toBe(420);
  expect(readFrameContentWidth(size(420))).toBeUndefined();
  expect(
    readFrameContentWidth({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: 420, width: 710 },
    }),
  ).toBe(710);
  expect(
    readFrameContentWidth({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: 0, width: 710 },
    }),
  ).toBeUndefined();
  expect(
    readFrameContentWidth({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: 420, width: 0 },
    }),
  ).toBe(0);

  for (const data of [size(0), size("420"), size(Infinity), null, "x", {}]) {
    expect(readFrameContentHeight(data)).toBeUndefined();
  }

  const link = (url: unknown, id: unknown = "omnyo-link-1") => ({
    jsonrpc: "2.0",
    id,
    method: "ui/open-link",
    params: { url },
  });

  expect(readFrameLinkRequest(link("https://example.com/a"))).toEqual({
    id: "omnyo-link-1",
    url: "https://example.com/a",
  });

  for (const data of [
    link("javascript:alert(1)"),
    link("file:///etc/passwd"),
    link("https://example.com", null),
    size(420),
  ]) {
    expect(readFrameLinkRequest(data)).toBeUndefined();
  }

  const scroll = (params: unknown) => ({
    jsonrpc: "2.0",
    method: "omnyo/notifications/scroll-input",
    params,
  });

  expect(readFrameScrollInput(scroll({ kind: "wheel", deltaY: -3 }))).toEqual({
    kind: "wheel",
    deltaY: -3,
  });
  expect(readFrameScrollInput(scroll({ kind: "touch" }))).toEqual({
    kind: "touch",
  });

  for (const data of [
    scroll({ kind: "wheel" }),
    scroll({ kind: "wheel", deltaY: NaN }),
    scroll({ kind: "pinch" }),
    size(420),
  ]) {
    expect(readFrameScrollInput(data)).toBeUndefined();
  }

  expect(frameResult(7)).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  expect(frameThemeMessage(theme)).toMatchObject({
    method: "ui/notifications/host-context-changed",
    params: { theme: "dark", styles: { variables: theme.variables } },
  });
});

it("ships a bootstrap that reports the page size and applies a theme sent by the host only", () => {
  const framed = frameDocument("<p>hi</p>", options);
  const page = new DOMParser().parseFromString(framed, "text/html");
  const script = page.scripts[0]?.textContent ?? "";
  const posted: unknown[] = [];
  const host = { postMessage: (data: unknown) => posted.push(data) };

  const pageWindow = Object.assign(new EventTarget(), {
    parent: host,
    innerWidth: 710,
  });

  new Function("window", "document", script)(pageWindow, page);

  const themeStyle = () =>
    page.getElementById("omnyo-theme")?.textContent ?? "";

  const send = (data: unknown, source: unknown) => {
    pageWindow.dispatchEvent(
      Object.assign(new Event("message"), { data, source }),
    );
  };

  pageWindow.dispatchEvent(new Event("load"));
  expect(posted).toEqual([
    {
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: expect.any(Number), width: 710 },
    },
  ]);

  const light = frameTheme("light", (token) =>
    token === "--background" ? "white;}body{display:none" : "",
  );

  posted.length = 0;
  pageWindow.dispatchEvent(Object.assign(new Event("wheel"), { deltaY: -40 }));
  pageWindow.dispatchEvent(new Event("touchmove"));
  expect(posted.map(readFrameScrollInput)).toEqual([
    { kind: "wheel", deltaY: -40 },
    { kind: "touch" },
  ]);

  send(frameThemeMessage(light), pageWindow);
  expect(themeStyle()).toContain(":root{color-scheme:dark;");

  send(frameThemeMessage(light), host);
  expect(themeStyle()).toContain(
    ":root{color-scheme:light;--background:whitebodydisplay:none;",
  );
  expect(themeStyle()).toContain("body{margin:0}");
});

it("clamps frame heights and validates frame message payloads strictly", () => {
  expect(clampFrameHeight(10)).toBe(FRAME_MIN_HEIGHT);
  expect(clampFrameHeight(5000)).toBe(FRAME_MAX_HEIGHT);
  expect(clampFrameHeight(249.6)).toBe(250);
  expect(
    frameHeight({
      requested: null,
      contentHeight: undefined,
      remembered: undefined,
    }),
  ).toBe(FRAME_HEIGHT_BEFORE_FIRST_REPORT);
  expect(
    frameHeight({ requested: 300, contentHeight: 600, remembered: undefined }),
  ).toBe(300);
  expect(
    frameHeight({ requested: 500, contentHeight: undefined, remembered: 380 }),
  ).toBe(380);

  expect(readFrameContentHeight(null)).toBeUndefined();
  expect(readFrameContentHeight({ jsonrpc: "1.0" })).toBeUndefined();
  expect(
    readFrameContentHeight({
      jsonrpc: "2.0",
      method: "other",
      params: { height: 100 },
    }),
  ).toBeUndefined();
  expect(
    readFrameContentHeight({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: 0 },
    }),
  ).toBeUndefined();
  expect(
    readFrameContentHeight({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: Number.POSITIVE_INFINITY },
    }),
  ).toBeUndefined();
  expect(
    readFrameContentHeight({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: 320 },
    }),
  ).toBe(320);

  expect(readFrameScrollInput(null)).toBeUndefined();
  expect(
    readFrameScrollInput({
      jsonrpc: "2.0",
      method: "omnyo/notifications/scroll-input",
      params: { kind: "touch" },
    }),
  ).toEqual({ kind: "touch" });
  expect(
    readFrameScrollInput({
      jsonrpc: "2.0",
      method: "omnyo/notifications/scroll-input",
      params: { kind: "wheel", deltaY: 120 },
    }),
  ).toEqual({ kind: "wheel", deltaY: 120 });
  expect(
    readFrameScrollInput({
      jsonrpc: "2.0",
      method: "omnyo/notifications/scroll-input",
      params: { kind: "wheel", deltaY: Number.NaN },
    }),
  ).toBeUndefined();

  expect(
    readFrameLinkRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/open-link",
      params: { url: "javascript:alert(1)" },
    }),
  ).toBeUndefined();
  expect(
    readFrameLinkRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "ui/open-link",
      params: { url: "https://omnyo.app/docs" },
    }),
  ).toEqual({ id: 2, url: "https://omnyo.app/docs" });
  expect(frameResult("r1")).toEqual({ jsonrpc: "2.0", id: "r1", result: {} });
});

it("compares themes and clamps heights at the edges", () => {
  expect(
    frameThemesEqual(
      { appearance: "dark", variables: { "--a": "1" } },
      { appearance: "light", variables: { "--a": "1" } },
    ),
  ).toBe(false);
  expect(
    frameThemesEqual(
      { appearance: "dark", variables: { "--a": "1" } },
      { appearance: "dark", variables: { "--a": "2" } },
    ),
  ).toBe(false);
  expect(
    frameThemesEqual(
      { appearance: "dark", variables: { "--a": "1" } },
      { appearance: "dark", variables: { "--a": "1", "--b": "2" } },
    ),
  ).toBe(false);
  expect(
    frameHeight({
      requested: null,
      contentHeight: 3000,
      remembered: undefined,
    }),
  ).toBe(FRAME_MAX_HEIGHT);
  expect(
    frameHeight({ requested: 50, contentHeight: 300, remembered: undefined }),
  ).toBe(FRAME_MIN_HEIGHT);
  expect(
    frameHeight({ requested: 500, contentHeight: 120, remembered: 999 }),
  ).toBe(120);
  expect(frameThemeMessage(theme).jsonrpc).toBe("2.0");
});

function runHeightReporter() {
  const framed = new DOMParser().parseFromString(
    frameDocument("<p>x</p>", { theme }),
    "text/html",
  );

  const script = framed.scripts[0]?.textContent ?? "";

  const posted: number[] = [];
  const widths: (number | undefined)[] = [];

  const host = {
    postMessage: (data: unknown) => {
      const height = readFrameContentHeight(data);

      if (height === undefined) return;
      posted.push(height);
      widths.push(readFrameContentWidth(data));
    },
  };

  const pageWindow = Object.assign(new EventTarget(), {
    parent: host,
    innerHeight: 224,
    innerWidth: 710,
  });

  const state = { content: 300, tiedOffset: null as number | null };

  const contentHeight = () =>
    state.tiedOffset === null
      ? state.content
      : pageWindow.innerHeight + state.tiedOffset;

  const page = Object.assign(new EventTarget(), {
    body: null,
    getElementById: (id: string) => framed.getElementById(id),
    documentElement: {
      get scrollHeight() {
        return Math.max(Math.round(contentHeight()), pageWindow.innerHeight);
      },
      get clientHeight() {
        return pageWindow.innerHeight;
      },
      getBoundingClientRect: () => ({ height: contentHeight() }),
    },
  });

  new Function("window", "document", script)(pageWindow, page);

  const measure = () => pageWindow.dispatchEvent(new Event("load"));

  const hostResizes = (height: number, width = pageWindow.innerWidth) => {
    pageWindow.innerHeight = height;
    pageWindow.innerWidth = width;
    pageWindow.dispatchEvent(new Event("resize"));
    measure();
  };

  return { posted, widths, state, measure, hostResizes };
}

it("reports each content height once and stops chasing a page tied to the frame's height", () => {
  const { posted, state, measure, hostResizes } = runHeightReporter();

  measure();
  expect(posted).toEqual([300]);
  hostResizes(300);
  measure();
  expect(posted).toEqual([300]);

  state.content = 120;
  measure();
  expect(posted).toEqual([300, 120]);
  hostResizes(120);

  state.tiedOffset = 20;
  measure();
  expect(posted).toEqual([300, 120, 140]);
  hostResizes(140);
  expect(posted).toEqual([300, 120, 140, 160]);
  hostResizes(160);
  hostResizes(160);
  expect(posted).toEqual([300, 120, 140, 160]);

  state.tiedOffset = 70;
  measure();
  expect(posted).toEqual([300, 120, 140, 160, 230]);
  hostResizes(230);
  expect(posted).toEqual([300, 120, 140, 160, 230]);
});

it("still reports real growth that lands together with the host's resize", () => {
  const { posted, state, measure, hostResizes } = runHeightReporter();

  measure();
  hostResizes(300);
  state.content = 500;
  measure();
  expect(posted).toEqual([300, 500]);

  state.content = 700;
  hostResizes(500);
  expect(posted).toEqual([300, 500, 700]);
  hostResizes(700);
  expect(posted).toEqual([300, 500, 700]);
});

it("reports the same height for fractional content whether or not it overflows the frame", () => {
  const { posted, state, measure, hostResizes } = runHeightReporter();

  state.content = 574.4;
  measure();
  expect(posted).toEqual([575]);
  hostResizes(575);
  expect(posted).toEqual([575]);
});

it("waits for the frame's width and reports again when the width changes at the same height", () => {
  const { posted, widths, hostResizes } = runHeightReporter();

  hostResizes(224, 0);
  expect(posted).toEqual([]);
  hostResizes(224, 710);
  hostResizes(300, 300);
  expect(posted).toEqual([300, 300]);
  expect(widths).toEqual([710, 300]);
  hostResizes(300, 300);
  expect(posted).toEqual([300, 300]);
});

it("forwards file context clicks but preserves native text selection menus", () => {
  const page = new DOMParser().parseFromString(
    frameDocument("<p>hi</p>", options),
    "text/html",
  );

  const posted: unknown[] = [];

  const host = Object.assign(new EventTarget(), {
    parent: { postMessage: (data: unknown) => posted.push(data) },
    getSelection: (): string => "",
  });

  new Function("window", "document", page.scripts[0]!.textContent!)(host, page);

  const click = new MouseEvent("contextmenu", {
    cancelable: true,
    clientX: 21,
    clientY: 9,
  });

  expect(host.dispatchEvent(click)).toBe(false);
  expect(posted).toEqual([
    { jsonrpc: "2.0", method: "ui/context-menu", params: { x: 21, y: 9 } },
  ]);
  host.getSelection = () => "selected";
  expect(
    host.dispatchEvent(new MouseEvent("contextmenu", { cancelable: true })),
  ).toBe(true);
  expect(posted).toHaveLength(1);
  expect(frameDocument("<p>hi</p>", { theme: options.theme })).not.toContain(
    "ui/context-menu",
  );
});
