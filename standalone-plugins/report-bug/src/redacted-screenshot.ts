import type { ScreenshotAttachment } from "./contract.ts";

export interface RedactionSummary {
  redactedRegionCount: number;
  redactedTextCount: number;
}

export interface WireframeRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: "sidebar" | "header" | "redacted" | "chrome" | "composer";
}

export interface PreparedDomSnapshot {
  width: number;
  height: number;
  dpr: number;
  colorScheme: "dark" | "light";
  backgroundColor: string;
  rootStyleText: string;
  inlineCssText: string;
  cloneRoot: HTMLElement;
  redaction: RedactionSummary;
  wireframeRegions: readonly WireframeRegion[];
}

export interface CapturedViewportScreenshot {
  attachment: ScreenshotAttachment;
  previewUrl: string;
  redactedRegionCount: number;
  redactedTextCount: number;
  mode: "dom-svg" | "wireframe-fallback";
}

const MAX_EXPORT_WIDTH_PX = 1600;

const MAX_PNG_BYTES = 900_000;

const TITLE_AND_NAV_REDACTION_SELECTOR = [
  '[data-testid="thread-title-bar-title"]',
  '[data-testid="thread-header-meta"]',
  '[data-testid="app-top-rail-breadcrumbs"]',
  '[data-testid="app-title-bar-page-chrome"]',
  "[data-sidebar-thread-id]",
  "[data-sidebar-selectable-thread]",
  "[data-sidebar-windowed-item]",
  "[data-sidebar-rename-anchor]",
  "[data-sidebar-rename-row]",
  '[data-testid="home-greeting"]',
  '[data-testid="home-status-cards"]',
  '[data-testid="notification-row"]',
  '[data-testid="command-palette"] [role="option"]',
  '[data-testid="plugin-panel-title-bar-title"]',
  '[data-testid="nav-rail-projects"]',
].join(", ");

const CHAT_AND_CONTENT_REDACTION_SELECTOR = [
  "[data-timeline-row-list]",
  "[data-timeline-row-id]",
  "[data-message-column]",
  "[data-sidebar-swipe-selectable]",
  "[data-message-actions-target]",
  "[data-compaction-queued-message]",
  "[data-turn-activity-details]",
  "[data-timeline-file-diff]",
  "[data-timeline-turn-activity]",
  "[data-sent-message-inline-editor-host]",
  "[data-thread-toc]",
  '[data-testid="timeline-output-preview-note"]',
  "[data-promptbox]",
  "[data-promptbox-input-region]",
  '[data-testid="root-compose-compact-composer"]',
  '[data-testid="plugin-file-opener-tab-content"]',
  ".monaco-editor",
  ".xterm",
  "[data-terminal]",
  '[data-testid*="terminal"]',
  "textarea",
  "[contenteditable]",
  'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="button"]):not([type="submit"]):not([type="reset"])',
  "[data-redact-bug-report]",
].join(", ");

const THREAD_PANE_PROSE_SELECTOR = [
  "article",
  "pre",
  "code",
  "blockquote",
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "td",
  "th",
  "[data-message-time]",
  '[data-testid*="message"]',
  '[data-testid*="timeline"]',
  '[data-testid*="turn"]',
  '[data-testid*="prose"]',
].join(", ");

const THREAD_HEADER_KEEP_SELECTOR = [
  "[data-thread-header-workflow-actions]",
  "[data-thread-header-pane-actions]",
  '[data-testid="split-workspace-panel-toggle"]',
].join(", ");

const REDACTED_ATTRIBUTES = [
  "value",
  "placeholder",
  "title",
  "aria-label",
  "aria-description",
  "alt",
  "data-placeholder",
  "data-markdown-image-original-src",
] as const;

const ROOT_CSS_VARS_FALLBACK = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--border",
  "--input",
  "--ring",
  "--sidebar",
  "--sidebar-foreground",
  "--sidebar-border",
  "--sidebar-accent",
  "--sidebar-accent-foreground",
  "--surface-recessed",
  "--surface-raised",
  "--material-chrome",
  "--material-line",
  "--font-sans",
  "--font-mono",
];

function createRedactedBar(doc: Document, charCount: number): HTMLSpanElement {
  const bar = doc.createElement("span");
  const clampedCh = Math.max(4, Math.min(34, Math.round(charCount * 0.65)));
  bar.setAttribute("data-redacted-bar", "");
  bar.setAttribute("aria-hidden", "true");
  bar.setAttribute(
    "style",
    `display:inline-block;width:${clampedCh}ch;max-width:100%;height:0.78em;border-radius:999px;background:rgba(136,144,158,0.34);vertical-align:middle;margin:0 0.12em;pointer-events:none;`,
  );

  return bar;
}

function scrubElementAttributes(element: Element): void {
  for (const attr of REDACTED_ATTRIBUTES) {
    if (element.hasAttribute(attr)) {
      element.setAttribute(attr, "");
    }
  }

  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    element.value = "";
    element.defaultValue = "";
  }
}

function isTextNode(node: Node): node is Text {
  return node.nodeType === 3;
}

function replaceTextNodesWithBars(
  root: Element,
  doc: Document,
  preserveCheckboxes: boolean,
): number {
  let replaced = 0;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const textNodes: Text[] = [];

  for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
    if (isTextNode(current)) {
      textNodes.push(current);
    }
  }

  for (const textNode of textNodes) {
    const raw = textNode.nodeValue ?? "";
    const trimmed = raw.trim();

    if (trimmed === "") continue;

    if (preserveCheckboxes) {
      const parent = textNode.parentElement;

      if (parent !== null && parent.closest(THREAD_HEADER_KEEP_SELECTOR) !== null) {
        continue;
      }
    }

    const bar = createRedactedBar(doc, trimmed.length);
    textNode.parentNode?.replaceChild(bar, textNode);
    replaced += 1;
  }

  return replaced;
}

function neutralizeRedactedVisuals(container: Element, doc: Document): void {
  const formInputs = container.querySelectorAll("textarea, input");

  for (const field of formInputs) {
    scrubElementAttributes(field);

    if (
      field instanceof HTMLInputElement &&
      (field.type === "checkbox" || field.type === "radio")
    ) {
      continue;
    }

    const replacement = doc.createElement("div");
    replacement.setAttribute("data-redacted-field", "");
    replacement.setAttribute(
      "style",
      "display:flex;align-items:center;gap:6px;min-height:28px;padding:6px 10px;border-radius:6px;border:1px solid rgba(136,144,158,0.28);background:rgba(136,144,158,0.1);",
    );
    replacement.appendChild(createRedactedBar(doc, 18));
    field.parentNode?.replaceChild(replacement, field);
  }

  const mediaNodes = container.querySelectorAll("img, canvas, video, picture");

  for (const media of mediaNodes) {
    const box = doc.createElement("div");
    box.setAttribute("data-redacted-media", "");
    box.setAttribute(
      "style",
      "display:block;width:100%;min-height:48px;border-radius:6px;background:rgba(136,144,158,0.22);",
    );
    media.parentNode?.replaceChild(box, media);
  }
}

export function redactClonedTree(cloneRoot: HTMLElement, doc: Document): RedactionSummary {
  const overlayNodes = cloneRoot.querySelectorAll(
    '[data-report-bug-overlay], [data-slot="dialog-overlay"], script, noscript, template',
  );

  for (const node of overlayNodes) {
    node.remove();
  }

  const targets = new Set<Element>();

  for (const el of cloneRoot.querySelectorAll(TITLE_AND_NAV_REDACTION_SELECTOR)) {
    targets.add(el);
  }

  for (const el of cloneRoot.querySelectorAll(CHAT_AND_CONTENT_REDACTION_SELECTOR)) {
    targets.add(el);
  }

  for (const pane of cloneRoot.querySelectorAll("[data-thread-window]")) {
    for (const prose of pane.querySelectorAll(THREAD_PANE_PROSE_SELECTOR)) {
      if (prose.closest(THREAD_HEADER_KEEP_SELECTOR) === null) {
        targets.add(prose);
      }
    }
  }

  // Only keep outermost redaction roots so descendant loops don't double-count.
  const outermost: Element[] = [];

  for (const candidate of targets) {
    let nested = false;

    for (const parent of targets) {
      if (parent !== candidate && parent.contains(candidate)) {
        nested = true;
        break;
      }
    }

    if (!nested) outermost.push(candidate);
  }

  let redactedTextCount = 0;

  for (const target of outermost) {
    target.setAttribute("data-redacted-region", "");
    scrubElementAttributes(target);

    for (const descendant of target.querySelectorAll("*")) {
      scrubElementAttributes(descendant);
    }

    neutralizeRedactedVisuals(target, doc);
    redactedTextCount += replaceTextNodesWithBars(target, doc, false);
  }

  // Second safety pass inside any [data-thread-window] for loose prose outside header bars.
  for (const pane of cloneRoot.querySelectorAll("[data-thread-window]")) {
    redactedTextCount += replaceTextNodesWithBars(pane, doc, true);
  }

  return {
    redactedRegionCount: outermost.length,
    redactedTextCount,
  };
}

function collectRootCssVariables(doc: Document, win: Window): string {
  const computed = win.getComputedStyle(doc.documentElement);
  const declarations: string[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < computed.length; i += 1) {
    const prop = computed.item(i);

    if (!prop.startsWith("--")) continue;

    const val = computed.getPropertyValue(prop).trim();

    if (val !== "") {
      seen.add(prop);
      declarations.push(`${prop}:${val};`);
    }
  }

  for (const prop of ROOT_CSS_VARS_FALLBACK) {
    if (seen.has(prop)) continue;

    const val = computed.getPropertyValue(prop).trim();

    if (val !== "") {
      declarations.push(`${prop}:${val};`);
    }
  }

  return `:root{${declarations.join("")}}`;
}

function collectSameOriginStyles(doc: Document): string {
  const rules: string[] = [];

  for (const sheet of doc.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        rules.push(rule.cssText);
      }
    } catch {
      // Cross-origin sheets cannot be read via CSSOM; skip safely.
    }
  }

  return rules.join("\n");
}

function syncVisualTreeState(originalRoot: Element, clonedRoot: Element, doc: Document): void {
  const origElements = [originalRoot, ...originalRoot.querySelectorAll("*")];
  const cloneElements = [clonedRoot, ...clonedRoot.querySelectorAll("*")];
  const count = Math.min(origElements.length, cloneElements.length);

  for (let index = 0; index < count; index += 1) {
    const orig = origElements[index];
    const clone = cloneElements[index];

    if (orig === undefined || clone === undefined) continue;

    if (orig instanceof HTMLElement && clone instanceof HTMLElement) {
      if (orig.scrollTop > 0 || orig.scrollLeft > 0) {
        clone.setAttribute("data-rb-scroll-top", String(orig.scrollTop));
        clone.setAttribute("data-rb-scroll-left", String(orig.scrollLeft));
      }
    }

    if (orig instanceof HTMLCanvasElement && clone instanceof HTMLCanvasElement) {
      if (orig.closest(".xterm, [data-terminal], [data-redact-bug-report]") === null) {
        try {
          const dataUrl = orig.toDataURL("image/png");
          const img = doc.createElement("img");
          img.src = dataUrl;
          img.setAttribute(
            "style",
            clone.getAttribute("style") ?? "width:100%;height:100%;display:block;",
          );
          clone.parentNode?.replaceChild(img, clone);
        } catch {
          // Ignore tainted canvases safely.
        }
      }
    }

    if (
      orig instanceof HTMLInputElement &&
      clone instanceof HTMLInputElement &&
      (orig.type === "checkbox" || orig.type === "radio")
    ) {
      if (orig.checked) clone.setAttribute("checked", "");
      else clone.removeAttribute("checked");
    }
  }
}

function applyScrollTransforms(cloneRoot: HTMLElement, doc: Document): void {
  const scrolled = [...cloneRoot.querySelectorAll("[data-rb-scroll-top], [data-rb-scroll-left]")];

  for (const el of scrolled) {
    if (!(el instanceof HTMLElement)) continue;

    const top = Number(el.getAttribute("data-rb-scroll-top") ?? "0");
    const left = Number(el.getAttribute("data-rb-scroll-left") ?? "0");
    el.removeAttribute("data-rb-scroll-top");
    el.removeAttribute("data-rb-scroll-left");

    if (top === 0 && left === 0) continue;

    const wrapper = doc.createElement("div");
    wrapper.setAttribute("style", `transform:translate(${-left}px, ${-top}px);`);

    while (el.firstChild !== null) {
      wrapper.appendChild(el.firstChild);
    }

    el.appendChild(wrapper);
  }
}

function collectWireframeRegions(doc: Document, width: number, height: number): WireframeRegion[] {
  const regions: WireframeRegion[] = [];

  const pushRects = (selector: string, kind: WireframeRegion["kind"], limit = 40) => {
    const nodes = doc.querySelectorAll(selector);
    let added = 0;

    for (const node of nodes) {
      if (added >= limit) break;

      if (!(node instanceof Element)) continue;

      if (node.closest("[data-report-bug-overlay]") !== null) continue;

      const rect = node.getBoundingClientRect();

      if (
        rect.width <= 2 ||
        rect.height <= 2 ||
        rect.right <= 0 ||
        rect.bottom <= 0 ||
        rect.left >= width ||
        rect.top >= height
      ) {
        continue;
      }

      regions.push({
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.min(width, Math.round(rect.width)),
        height: Math.min(height, Math.round(rect.height)),
        kind,
      });
      added += 1;
    }
  };

  pushRects('[data-sidebar="sidebar"]', "sidebar", 4);
  pushRects('[data-testid="app-window-title-bar"]', "header", 4);
  pushRects('[data-testid="app-footer"]', "chrome", 4);
  pushRects("[data-promptbox]", "composer", 4);
  pushRects(
    `${TITLE_AND_NAV_REDACTION_SELECTOR}, [data-timeline-row-id], [data-message-column]`,
    "redacted",
    50,
  );

  return regions;
}

export function prepareRedactedDomSnapshot(
  doc: Document = document,
  win: Window = window,
): PreparedDomSnapshot {
  const width = Math.max(320, Math.round(win.innerWidth || 1280));
  const height = Math.max(240, Math.round(win.innerHeight || 800));
  const rawDpr = win.devicePixelRatio;

  const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, Math.max(1, rawDpr)) : 1;

  const isLight =
    doc.documentElement.classList.contains("light") &&
    !doc.documentElement.classList.contains("dark");

  const computedBodyBg = doc.body ? win.getComputedStyle(doc.body).backgroundColor : "";

  const computedRootBg = win.getComputedStyle(doc.documentElement).backgroundColor;

  const fallbackBg = isLight ? "#f8f9fb" : "#0b0d11";

  const backgroundColor =
    computedBodyBg && computedBodyBg !== "rgba(0, 0, 0, 0)" && computedBodyBg !== "transparent"
      ? computedBodyBg
      : computedRootBg && computedRootBg !== "rgba(0, 0, 0, 0)" && computedRootBg !== "transparent"
        ? computedRootBg
        : fallbackBg;

  const cloneBody = doc.body.cloneNode(true);

  const cloneRoot = cloneBody instanceof HTMLElement ? cloneBody : doc.createElement("body");

  syncVisualTreeState(doc.body, cloneRoot, doc);
  const redaction = redactClonedTree(cloneRoot, doc);
  applyScrollTransforms(cloneRoot, doc);

  return {
    width,
    height,
    dpr,
    colorScheme: isLight ? "light" : "dark",
    backgroundColor,
    rootStyleText: collectRootCssVariables(doc, win),
    inlineCssText: collectSameOriginStyles(doc),
    cloneRoot,
    redaction,
    wireframeRegions: collectWireframeRegions(doc, width, height),
  };
}

function isXmlDisallowedCodeUnit(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
    code === 0xfffe ||
    code === 0xffff
  );
}

/** Strips control/non-character code units permitted in HTML5 but rejected by XML 1.0 SVG parsers. */
export function stripXmlDisallowedChars(input: string): string {
  let firstBadIndex = -1;

  for (let i = 0; i < input.length; i += 1) {
    if (isXmlDisallowedCodeUnit(input.charCodeAt(i))) {
      firstBadIndex = i;
      break;
    }
  }

  if (firstBadIndex === -1) return input;

  let result = input.slice(0, firstBadIndex);

  for (let i = firstBadIndex + 1; i < input.length; i += 1) {
    if (!isXmlDisallowedCodeUnit(input.charCodeAt(i))) {
      result += input[i];
    }
  }

  return result;
}

export function buildRedactedSvgMarkup(prepared: PreparedDomSnapshot): string {
  const serializer = new XMLSerializer();

  const serializedBody = stripXmlDisallowedChars(serializer.serializeToString(prepared.cloneRoot));

  const rootClass = prepared.colorScheme === "dark" ? "dark" : "light";

  const escapedCss = stripXmlDisallowedChars(
    `${prepared.rootStyleText}\n${prepared.inlineCssText}\nhtml,body{margin:0;padding:0;width:${prepared.width}px;height:${prepared.height}px;overflow:hidden;background:${prepared.backgroundColor};}`.replaceAll(
      "]]>",
      "]]&gt;",
    ),
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${prepared.width}" height="${prepared.height}" viewBox="0 0 ${prepared.width} ${prepared.height}">`,
    `<foreignObject width="100%" height="100%">`,
    `<html xmlns="http://www.w3.org/1999/xhtml" class="${rootClass}">`,
    `<head><style><![CDATA[${escapedCss}]]></style></head>`,
    serializedBody,
    `</html>`,
    `</foreignObject>`,
    `</svg>`,
  ].join("");
}

function encodeCanvasResult(
  canvas: HTMLCanvasElement,
  prepared: PreparedDomSnapshot,
  mode: CapturedViewportScreenshot["mode"],
): Promise<CapturedViewportScreenshot> {
  return new Promise((resolve, reject) => {
    const finishWithBlob = (blob: Blob, mimeType: "image/png" | "image/jpeg") => {
      const reader = new FileReader();

      reader.onerror = () => reject(new Error("Could not read image blob."));
      reader.onload = () => {
        const dataUrl = String(reader.result ?? "");
        const commaIndex = dataUrl.indexOf(",");

        if (commaIndex === -1) {
          reject(new Error("Could not encode screenshot data URL."));

          return;
        }

        const base64 = dataUrl.slice(commaIndex + 1);
        const ext = mimeType === "image/png" ? "png" : "jpg";

        resolve({
          attachment: {
            kind: "viewport-redacted",
            filename: `omnyo-view-redacted.${ext}`,
            mimeType,
            width: canvas.width,
            height: canvas.height,
            base64,
            redacted: true,
            redactedRegionCount: prepared.redaction.redactedRegionCount,
            redactedTextCount: prepared.redaction.redactedTextCount,
          },
          previewUrl: dataUrl,
          redactedRegionCount: prepared.redaction.redactedRegionCount,
          redactedTextCount: prepared.redaction.redactedTextCount,
          mode,
        });
      };

      reader.readAsDataURL(blob);
    };

    canvas.toBlob((pngBlob) => {
      if (pngBlob === null) {
        reject(new Error("Canvas screenshot encoding failed."));

        return;
      }

      if (pngBlob.size <= MAX_PNG_BYTES) {
        finishWithBlob(pngBlob, "image/png");

        return;
      }

      canvas.toBlob(
        (jpegBlob) => {
          if (jpegBlob === null) {
            finishWithBlob(pngBlob, "image/png");

            return;
          }

          finishWithBlob(jpegBlob, "image/jpeg");
        },
        "image/jpeg",
        0.86,
      );
    }, "image/png");
  });
}

function renderWireframeFallbackCanvas(
  prepared: PreparedDomSnapshot,
  doc: Document,
): HTMLCanvasElement {
  const scale = Math.min(prepared.dpr, MAX_EXPORT_WIDTH_PX / prepared.width);
  const canvas = doc.createElement("canvas");
  canvas.width = Math.max(1, Math.round(prepared.width * scale));
  canvas.height = Math.max(1, Math.round(prepared.height * scale));
  const ctx = canvas.getContext("2d");

  if (ctx === null) return canvas;

  ctx.scale(scale, scale);
  ctx.fillStyle = prepared.colorScheme === "dark" ? "#0e1015" : "#f5f7fa";
  ctx.fillRect(0, 0, prepared.width, prepared.height);

  for (const region of prepared.wireframeRegions) {
    if (region.kind === "sidebar") {
      ctx.fillStyle = prepared.colorScheme === "dark" ? "#151821" : "#eaeef4";
      ctx.fillRect(region.x, region.y, region.width, region.height);
    } else if (region.kind === "header" || region.kind === "chrome") {
      ctx.fillStyle = prepared.colorScheme === "dark" ? "#181c26" : "#e3e8f0";
      ctx.fillRect(region.x, region.y, region.width, region.height);
    } else if (region.kind === "composer") {
      ctx.fillStyle = prepared.colorScheme === "dark" ? "#1a1f2b" : "#ffffff";
      ctx.strokeStyle =
        prepared.colorScheme === "dark" ? "rgba(255,255,255,0.1)" : "rgba(15,23,42,0.12)";
      ctx.fillRect(region.x, region.y, region.width, region.height);
      ctx.strokeRect(region.x, region.y, region.width, region.height);
    } else {
      ctx.fillStyle =
        prepared.colorScheme === "dark" ? "rgba(148,163,184,0.22)" : "rgba(71,85,105,0.18)";
      const radius = Math.min(6, region.height / 2);
      ctx.beginPath();
      ctx.roundRect(region.x, region.y, region.width, region.height, radius);
      ctx.fill();
    }
  }

  ctx.fillStyle = prepared.colorScheme === "dark" ? "rgba(226,232,240,0.7)" : "rgba(30,41,59,0.7)";
  ctx.font = "600 12px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(
    `Omnyo viewport wireframe (${prepared.redaction.redactedRegionCount} regions redacted)`,
    20,
    28,
  );

  return canvas;
}

export async function rasterizeRedactedSnapshot(
  prepared: PreparedDomSnapshot,
  doc: Document = document,
): Promise<CapturedViewportScreenshot> {
  const scale = Math.min(prepared.dpr, MAX_EXPORT_WIDTH_PX / prepared.width);
  const outWidth = Math.max(1, Math.round(prepared.width * scale));
  const outHeight = Math.max(1, Math.round(prepared.height * scale));
  const svgMarkup = buildRedactedSvgMarkup(prepared);

  try {
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();

      const timer = window.setTimeout(() => reject(new Error("SVG snapshot timed out.")), 2500);

      img.onload = () => {
        window.clearTimeout(timer);
        resolve(img);
      };

      img.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("SVG snapshot failed to load."));
      };

      img.src = svgDataUrl;
    });

    const canvas = doc.createElement("canvas");
    canvas.width = outWidth;
    canvas.height = outHeight;
    const ctx = canvas.getContext("2d");

    if (ctx === null) {
      throw new Error("2D canvas context is unavailable.");
    }

    ctx.fillStyle = prepared.backgroundColor;
    ctx.fillRect(0, 0, outWidth, outHeight);
    ctx.drawImage(image, 0, 0, outWidth, outHeight);

    return await encodeCanvasResult(canvas, prepared, "dom-svg");
  } catch {
    const fallbackCanvas = renderWireframeFallbackCanvas(prepared, doc);

    return encodeCanvasResult(fallbackCanvas, prepared, "wireframe-fallback");
  }
}
