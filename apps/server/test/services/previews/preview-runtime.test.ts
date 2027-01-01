import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import {
  createPreviewFrameFailure,
  createPreviewShell,
} from "../../../src/services/previews/preview-shell.js";
import { parse } from "acorn";
import {
  prepareJavaScript,
  readJavaScriptPlan,
  previewDigest,
} from "@omnyo/host-daemon-contract/preview-javascript";
import {
  previewBootstrap,
  previewContentUrl,
  rewritePreviewJavaScript,
  rewritePreviewCss,
  rewritePreviewHtml,
} from "../../../src/services/previews/preview-runtime.js";

const context = {
  contentBase: "/preview-content/prv_test/cap",
  localUrl: new URL("http://localhost:4399/compare/superwhisper"),
  sourceUrl: new URL("http://localhost:4399/assets/main.js"),
};

describe("build-time preview analysis", () => {
  it("binds the plan to the served bytes and resolves modules per grant and source URL", () => {
    const source =
      'const title = "🌊"; import "./index.js"; export * from "/api.js"; const here=import.meta.url; const f=(location)=>location; const redirect=window.location; import("./lazy.js");';

    const prepared = prepareJavaScript(source);

    if (!prepared) throw new Error("No plan");
    const plan = readJavaScriptPlan(Buffer.from(source), prepared.encoded);
    expect(plan).toBeDefined();
    expect(
      readJavaScriptPlan(Buffer.from(source + " "), prepared.encoded),
    ).toBeUndefined();
    expect(readJavaScriptPlan(Buffer.from(source), "not-json")).toBeUndefined();

    for (const id of ["one", "two"]) {
      const current = {
        ...context,
        contentBase: "/preview-content/prv_test/" + id,
        sourceUrl: new URL("http://localhost:4399/" + id + "/app.js?v=1"),
      };

      const output = rewritePreviewJavaScript(source, current, plan);
      expect(output).toBe(rewritePreviewJavaScript(source, current));
      expect(output).toContain(current.contentBase + "/" + id + "/index.js");
      expect(output).toContain(current.sourceUrl.href);
      expect(output).toContain("(location)=>location");
      expect(output).toContain("globalThis.__OMNYO_PREVIEW__.location");
      expect(output).not.toContain(id === "one" ? "/two/" : "/one/");
      parse(output, { ecmaVersion: "latest", sourceType: "module" });
    }
  });
  it("preserves normalized receiver names with Unicode escapes", () => {
    const source = "w\\u0069n.location; \\u{61}bc.location";
    const prepared = prepareJavaScript(source);

    if (!prepared) throw new Error("Missing prepared script");
    const plan = readJavaScriptPlan(Buffer.from(source), prepared.encoded);
    const output = rewritePreviewJavaScript(source, context, plan);
    expect(output).toContain("locationTarget(win)");
    expect(output).toContain("locationTarget(abc)");
  });

  it("rejects malformed, oversized and out-of-bounds operations", () => {
    const input = Buffer.from("location");
    const digest = previewDigest(input);

    for (const operations of [
      [[0, 9, "location"]],
      [[0, 8, "execute", "unsafe"]],
      [[8, 1, "target"]],
      [[0, 0, "module", "/x"]],
    ]) {
      const bad = Buffer.from(JSON.stringify({ digest, operations })).toString(
        "base64url",
      );

      expect(readJavaScriptPlan(input, bad)).toBeUndefined();
    }

    expect(readJavaScriptPlan(input, "x".repeat(32769))).toBeUndefined();
  });
});

describe("isolated preview runtime URLs", () => {
  it("gives application code the original path, query and browser-only fragment on first load", () => {
    const pageContext = {
      ...context,
      sourceUrl: new URL(
        "http://localhost:4399/compare/superwhisper?fixture=1",
      ),
    };

    class PreviewElement {}

    const result = runInNewContext(
      previewBootstrap(pageContext) +
        rewritePreviewJavaScript(
          `function route(options) {
            const browser = options?.window ?? (typeof document !== 'undefined' ? window : undefined);
            return browser?.location.pathname + browser.location.search + browser.location.hash;
          }
          ({href:location.href, route:route(), other:route({window:{location:new URL('https://other.test/other?q=2#elsewhere')}})})`,
          pageContext,
        ),
      {
        URL,
        window: {
          location: new URL(
            "http://omnyo.test/preview-content/prv_test/cap/compare/superwhisper?fixture=1#ready",
          ),
          fetch,
          WebSocket: class {},
        },
        history: {},
        document: { addEventListener() {} },
        XMLHttpRequest: class {},
        Element: PreviewElement,
        HTMLScriptElement: PreviewElement,
        HTMLImageElement: PreviewElement,
        HTMLSourceElement: PreviewElement,
        HTMLLinkElement: PreviewElement,
        HTMLAnchorElement: PreviewElement,
        HTMLFormElement: PreviewElement,
        HTMLIFrameElement: PreviewElement,
      },
    );

    expect(result).toEqual({
      href: "http://localhost:4399/compare/superwhisper?fixture=1#ready",
      route: "/compare/superwhisper?fixture=1#ready",
      other: "/other?q=2#elsewhere",
    });
  });
  it("routes loopback aliases and preserves root, relative, query and fragment paths", () => {
    expect(
      previewContentUrl("http://127.0.0.1:4399/a?x=1#ready", context),
    ).toBe(context.contentBase + "/a?x=1#ready");
    expect(previewContentUrl("./chunk.js", context)).toBe(
      context.contentBase + "/assets/chunk.js",
    );
    expect(previewContentUrl("http://localhost:4400/a", context)).toBe(
      "http://localhost:4400/a",
    );
    expect(previewContentUrl("https://example.com/a", context)).toBe(
      "https://example.com/a",
    );
  });
  it("uses parsed import and global references without changing strings, regexes or local variables", () => {
    const source = `import x from '/src/a.js';export {x};const text='window.location.href';const regexp=/window.location/;const y=window.location.pathname;const z=location.hash;const meta=import.meta.url;function own(window,location){return window.location+location.hash;}`;
    const result = rewritePreviewJavaScript(source, context);
    expect(result).toContain(`"${context.contentBase}/src/a.js"`);
    expect(result).toContain("'window.location.href'");
    expect(result).toContain("/window.location/");
    expect(result).toContain("globalThis.__OMNYO_PREVIEW__.location.pathname");
    expect(result).toContain("globalThis.__OMNYO_PREVIEW__.location.hash");
    expect(result).toContain("+location.hash;");
    expect(result).toContain(JSON.stringify(context.sourceUrl.href));
    expect(() =>
      parse(result, { ecmaVersion: "latest", sourceType: "module" }),
    ).not.toThrow();
  });
  it("keeps asset identities logical while rewriting native module specifiers", () => {
    const source = `const prefix='/_next/';const chunk='/_next/static/chunks/page.js';import '/_next/static/chunks/module.js';`;
    const result = rewritePreviewJavaScript(source, context);

    expect(result).toContain(`const prefix='/_next/'`);
    expect(result).toContain(`const chunk='/_next/static/chunks/page.js'`);
    expect(result).toContain(
      `import "${context.contentBase}/_next/static/chunks/module.js"`,
    );
  });
  it.each([
    "/_next/static/chunks/page.js?build=1",
    "http://localhost:4399/_next/static/chunks/page.js?build=1",
  ])(
    "resolves cached script loads using their original identity: %s",
    async (source) => {
      class PreviewElement {
        private readonly attributes = new Map<string, string>();

        getAttribute(name: string) {
          return this.attributes.get(name.toLowerCase()) ?? null;
        }

        setAttribute(name: string, value: string) {
          this.attributes.set(name.toLowerCase(), String(value));
        }
      }

      const nativeGetAttribute = PreviewElement.prototype.getAttribute;
      const nativeSetAttribute = PreviewElement.prototype.setAttribute;

      const documentUrl = new URL(
        `http://omnyo.test${context.contentBase}/compare/superwhisper`,
      );

      class PreviewScript extends PreviewElement {
        get src() {
          const value = nativeGetAttribute.call(this, "src");

          return value === null ? "" : new URL(value, documentUrl).href;
        }

        set src(value: string) {
          nativeSetAttribute.call(this, "src", value);
        }
      }

      class ResponsiveImage extends PreviewElement {
        get srcset() {
          return nativeGetAttribute.call(this, "srcset") ?? "";
        }

        set srcset(value: string) {
          nativeSetAttribute.call(this, "srcset", value);
        }
      }

      class ResponsiveSource extends PreviewElement {
        get srcset() {
          return nativeGetAttribute.call(this, "srcset") ?? "";
        }

        set srcset(value: string) {
          nativeSetAttribute.call(this, "srcset", value);
        }
      }

      const initial = new PreviewScript();
      nativeSetAttribute.call(
        initial,
        "src",
        previewContentUrl(source, context),
      );
      nativeSetAttribute.call(initial, "data-omnyo-preview-src", source);

      const foreign = new PreviewScript();
      nativeSetAttribute.call(
        foreign,
        "src",
        "/preview-content/other/cap/chunk.js",
      );
      nativeSetAttribute.call(foreign, "data-omnyo-preview-src", "/chunk.js");

      const result = await runInNewContext(
        previewBootstrap({
          ...context,
          sourceUrl: new URL("http://localhost:4399/compare/superwhisper"),
        }) +
          `(async()=>{
          const results=[];
          for(const mode of ["initial","property","attribute"]){
            let resolve;
            const loaded=new Promise(done=>{resolve=done;});
            const cache=new Map([[source,resolve]]);
            const script=mode==="initial"?initial:new HTMLScriptElement();
            if(mode==="property")script.src=source;
            if(mode==="attribute")script.setAttribute("src",source);
            cache.get(script.getAttribute("src"))?.("loaded");
            results.push({mode,state:await Promise.race([loaded,Promise.resolve("pending")]),attribute:script.getAttribute("src"),property:script.src,network:nativeGetAttribute.call(script,"src")});
          }
          history.pushState(null,"","/next");
            const responsive=[];
            for(const Constructor of [HTMLImageElement,HTMLSourceElement]){
              for(const mode of ["property","attribute"]){
                const image=new Constructor();
                const candidates="/_next/image?url=%2Fposter.jpg&w=384&q=75 384w, /_next/image?url=%2Fposter.jpg&w=640&q=75 640w";
                if(mode==="property")image.srcset=candidates;
                else image.setAttribute("srcSet",candidates);
                responsive.push(nativeGetAttribute.call(image,"srcset"));
              }
            }
            const dataImage=new HTMLImageElement();
            dataImage.srcset="data:image/png;base64,AAAA 1x, /poster.png 2x";
            return {results,responsive,dataSrcset:dataImage.srcset,initialAfterNavigation:initial.src,foreignAttribute:foreign.getAttribute("src"),foreignProperty:foreign.src};
        })()`,
        {
          URL,
          source,
          initial,
          foreign,
          nativeGetAttribute,
          window: {
            location: documentUrl,
            fetch,
            WebSocket: class {},
            parent: { postMessage() {} },
          },
          history: {},
          document: { addEventListener() {} },
          XMLHttpRequest: class {},
          Element: PreviewElement,
          HTMLScriptElement: PreviewScript,
          HTMLImageElement: ResponsiveImage,
          HTMLSourceElement: ResponsiveSource,
          HTMLLinkElement: class extends PreviewElement {},
          HTMLAnchorElement: class extends PreviewElement {},
          HTMLFormElement: class extends PreviewElement {},
          HTMLIFrameElement: class extends PreviewElement {},
        },
      );

      expect(result.results).toEqual(
        ["initial", "property", "attribute"].map((mode) => ({
          mode,
          state: "loaded",
          attribute: source,
          property: new URL(source, context.localUrl).href,
          network: previewContentUrl(source, context),
        })),
      );
      expect(result.initialAfterNavigation).toBe(
        new URL(source, context.localUrl).href,
      );
      expect(result.responsive).toEqual(
        Array(4).fill(
          `${context.contentBase}/_next/image?url=%2Fposter.jpg&w=384&q=75 384w, ${context.contentBase}/_next/image?url=%2Fposter.jpg&w=640&q=75 640w`,
        ),
      );
      expect(result.dataSrcset).toBe(
        `data:image/png;base64,AAAA 1x, ${context.contentBase}/poster.png 2x`,
      );
      expect(result.foreignAttribute).toBe(
        "/preview-content/other/cap/chunk.js",
      );
      expect(result.foreignProperty).toBe(
        "http://omnyo.test/preview-content/other/cap/chunk.js",
      );
    },
  );
  it("rewrites HTML assets, inline modules and CSS before their scripts execute", () => {
    const result = rewritePreviewHtml(
      `<html><head><link rel="stylesheet" href="/style.css"><script src="/_next/static/chunks/page.js"></script><script type="module">import '/src/a.js';window.route=location.pathname;</script></head><body><img src="/logo.svg"><a href="/next?q=1&amp;b=2">Next</a></body></html>`,
      context,
    );

    expect(result.indexOf("__OMNYO_PREVIEW__")).toBeLessThan(
      result.indexOf('href="' + context.contentBase + "/style.css"),
    );
    expect(result).toContain(`src="${context.contentBase}/logo.svg"`);
    expect(result).toContain(
      `data-omnyo-preview-src="/_next/static/chunks/page.js"`,
    );
    expect(result).toContain(`href="${context.contentBase}/next?q=1&amp;b=2"`);
    expect(
      rewritePreviewCss(
        `.logo{background:url('/logo.svg')}@import "/other.css";`,
        context,
      ),
    ).toContain(`url('${context.contentBase}/logo.svg')`);
  });
});

describe("preview shell activation", () => {
  it("keeps an in-flight or rendered preview and renews on restart and expiry", async () => {
    const html = await createPreviewShell("test").text();

    const script = [
      ...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/gu),
    ].at(-1)?.[1];

    if (!script) throw new Error("Missing preview shell script");
    const layer = { hidden: false, classList: { toggle() {} } };
    let focuses = 0;

    const frame = {
      src: "",
      contentWindow: {},
      onload: () => {},
      focus() {
        focuses++;
      },
    };

    let receive = (_event: unknown) => {};

    const ready = (source = frame.contentWindow, origin = "null") =>
      receive({ source, origin, data: { type: "omnyo-preview:ready" } });

    const element = {
      addEventListener() {},
      removeAttribute() {},
      replaceChildren() {},
      append() {},
    };

    let activate = () => {};

    let runId = "one";
    let now = 0;
    let grants = 0;
    let release = () => {};

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    runInNewContext(
      script,
      {
        Date: { now: () => now },
        URL,
        location: new URL("http://localhost/preview/test/"),
        clearTimeout() {},
        setTimeout() {},
        window: {
          addEventListener(name: string, handler: (event: unknown) => void) {
            if (name === "message") receive = handler;
          },
        },
        document: {
          getElementById: (id: string) =>
            id === "preview" ? frame : id === "state" ? layer : element,
          addEventListener: (name: string, handler: () => void) => {
            if (name === "visibilitychange") activate = handler;
          },
          visibilityState: "visible",
        },
        async fetch(path: string) {
          if (path.endsWith("/access")) {
            grants++;
            await held;

            return Response.json({
              contentBase: "/" + grants,
              runId,
              expiresAt: now + 1000,
              hostPort: "localhost:4399",
            });
          }

          if (path.endsWith("/status"))
            return Response.json({ state: "online", runId });

          return Response.json({
            url: "http://localhost:4399",
            hostName: "Host",
          });
        },
      },
      { timeout: 1000 },
    );
    activate();
    await settle();
    expect(grants).toBe(1);
    ready();
    expect(layer.hidden).toBe(false);
    release();
    await settle();
    activate();
    await settle();
    expect(frame.src).toBe("/1/");
    ready({});
    ready(frame.contentWindow, "http://localhost");
    expect(layer.hidden).toBe(false);
    ready();
    expect(layer.hidden).toBe(true);
    frame.onload();
    expect(focuses).toBe(1);
    activate();
    await settle();
    expect(layer.hidden).toBe(true);
    expect(grants).toBe(1);
    runId = "two";
    activate();
    await settle();
    expect(frame.src).toBe("/2/");
    expect(layer.hidden).toBe(false);
    frame.onload();
    now = 1001;
    activate();
    ready();
    expect(layer.hidden).toBe(false);
    await settle();
    expect(frame.src).toBe("/3/");
    frame.onload();
    expect(layer.hidden).toBe(true);
  });
});

describe("preview shell branding and theme", () => {
  it("keeps the shell and isolated error page aligned with both application palettes", async () => {
    const [theme, shell, failure] = await Promise.all([
      readFile(
        new URL("../../../../app/src/components/ui/theme.css", import.meta.url),
        "utf8",
      ),
      createPreviewShell("prv_registered").text(),
      createPreviewFrameFailure(502).text(),
    ]);

    const light = /^\.light\s*\{([^}]*)\}/mu.exec(theme)?.[1];
    const dark = /^\.dark\s*\{([^}]*)\}/mu.exec(theme)?.[1];

    const onyx =
      /^:root:where\(\.dark:not\(\[data-app-palette\]\)\)\s*\{([^}]*)\}/mu.exec(
        theme,
      )?.[1];

    if (!light || !dark || !onyx)
      throw new Error("Missing application palette");

    const declarations = (css: string) =>
      Object.fromEntries(
        Array.from(
          css.matchAll(/(--[\w-]+):\s*([^;]+);/gu),
          ([, key, value]) => [key, value],
        ),
      );

    const lightShell = /:root\s*\{([^}]*)\}/u.exec(shell)?.[1];
    const darkShell = /:root\.dark\s*\{([^}]*)\}/u.exec(shell)?.[1];

    if (!lightShell || !darkShell) throw new Error("Missing preview palette");

    for (const [appCss, previewCss] of [
      [light, lightShell],
      [light + dark + onyx, darkShell],
    ] as const) {
      const expected = declarations(appCss);
      const actual = declarations(previewCss);

      for (const token of [
        "--canvas",
        "--ink",
        "--primary",
        "--primary-foreground",
        "--input",
        "--state-hover",
        "--muted-foreground",
        "--subtle-foreground",
        "--destructive",
        "--ring",
      ]) {
        let value = expected[token];

        for (let depth = 0; depth < 4 && value !== actual[token]; depth++) {
          const alias = /^var\((--[\w-]+)\)$/u.exec(value);

          if (!alias) break;
          value = expected[alias[1]];
        }

        expect(actual[token], token).toBe(value);
      }
    }

    expect(failure).toContain(
      `@media(prefers-color-scheme:dark){:root {${darkShell}}}`,
    );
  });

  it.each([
    { preference: "light", systemDark: true, dark: false },
    { preference: "dark", systemDark: false, dark: true },
  ])(
    "uses the current Omnyo theme in a preview shell: $preference",
    async ({ preference, systemDark, dark }) => {
      const response = createPreviewShell("prv_registered");
      expect(response.status).toBe(200);
      const html = await response.text();
      const bootstrap = /<script nonce="[^"]+">([^<]+)<\/script>/u.exec(html);
      expect(bootstrap).not.toBeNull();
      const keys: string[] = [];
      const classes: string[] = [];
      runInNewContext(
        bootstrap?.[1] ?? "",
        {
          localStorage: {
            getItem(key: string) {
              keys.push(key);

              return key === "omnyo.theme" ? preference : null;
            },
          },
          matchMedia: () => ({ matches: systemDark }),
          document: {
            documentElement: {
              classList: { add: (name: string) => classes.push(name) },
            },
          },
        },
        { timeout: 1000 },
      );
      expect(keys).toEqual(["omnyo.theme"]);
      expect(classes.includes("dark")).toBe(dark);
      expect(html).toContain("<title>Omnyo preview</title>");
      expect(html).toContain(">Open Omnyo</a>");
    },
  );
});
