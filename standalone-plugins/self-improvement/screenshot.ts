// Serialize only the selected control's appearance. A page clone would include
// unrelated chats, form values, URLs and Customizer notes.
const masked = [
  "input",
  "select",
  "textarea",
  "[contenteditable]",
  "[data-self-improvement]",
  "[data-redact-bug-report]",
  "[data-private]",
  "[data-sensitive]",
  "[data-promptbox]",
  ".monaco-editor",
  ".xterm",
  "[data-terminal]",
  "iframe",
  "video",
  "audio",
  "canvas",
  "object",
  "embed",
  "img",
  "image",
].join(",");

const appearance = [
  "display",
  "box-sizing",
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "padding",
  "margin",
  "border",
  "border-radius",
  "background-color",
  "color",
  "box-shadow",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "white-space",
  "text-align",
  "text-transform",
  "text-decoration",
  "text-overflow",
  "overflow",
  "overflow-wrap",
  "opacity",
  "align-items",
  "align-self",
  "justify-content",
  "flex",
  "flex-direction",
  "flex-wrap",
  "gap",
  "grid-template-columns",
  "grid-template-rows",
  "position",
  "inset",
  "transform",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
];

const svgTags = new Set([
  "svg",
  "g",
  "path",
  "rect",
  "line",
  "polyline",
  "polygon",
  "circle",
  "ellipse",
]);

const svgGeometry = [
  "viewBox",
  "d",
  "points",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "width",
  "height",
  "transform",
  "fill-rule",
];

function backdrop(element: Element, win: Window) {
  for (let node: Element | null = element.parentElement; node; node = node.parentElement) {
    const color = win.getComputedStyle(node).backgroundColor;

    if (color && color !== "rgba(0, 0, 0, 0)" && color !== "transparent") return color;
  }

  return (
    win.getComputedStyle(element.ownerDocument.documentElement).getPropertyValue("--background") ||
    "white"
  );
}

const field = "input, select, textarea";

// A picked text field keeps its box and placeholder. Its value never leaves the page.
function paintField(element: Element, view: Window & typeof globalThis) {
  const copy = element.ownerDocument.createElement("div");
  const style = view.getComputedStyle(element);

  for (const key of appearance) {
    const value = style.getPropertyValue(key);

    if (value && !/url\s*\(/i.test(value)) copy.style.setProperty(key, value);
  }

  copy.style.display = "flex";
  copy.style.alignItems = element.localName === "textarea" ? "flex-start" : "center";

  const isText =
    element instanceof view.HTMLInputElement || element instanceof view.HTMLTextAreaElement;

  if (isText && element.value === "") {
    const hint = element.ownerDocument.createElement("span");
    hint.style.opacity = "0.6";
    hint.textContent = element.placeholder;
    copy.append(hint);
  }

  return copy;
}

const strictPrivateSelector =
  "textarea, input, [contenteditable], [data-private], [data-sensitive], [data-redact-bug-report]";

export function selectionSvg(element: Element) {
  const doc = element.ownerDocument;
  const win = doc.defaultView;

  const isField =
    element.matches(field) &&
    !element.matches("[data-private], [data-sensitive], [data-redact-bug-report]") &&
    !element.parentElement?.closest(masked);

  const isPromptboxControl =
    !isField &&
    element.closest("[data-promptbox]") !== null &&
    !element.matches(masked) &&
    element.querySelector(strictPrivateSelector) === null &&
    element.closest("[data-private], [data-sensitive], [data-redact-bug-report]") === null;

  const closestMasked = element.closest(masked);

  if (!win || (!isField && !isPromptboxControl && closestMasked !== null)) {
    throw new Error("Private selection");
  }

  const rect = element.getBoundingClientRect();
  const width = Math.ceil(rect.width);
  const height = Math.ceil(rect.height);

  if (!width || !height || width > 8192 || height > 8192)
    throw new Error("Invalid screenshot size");
  let remaining = 500;

  function paint(node: Element, view: Window & typeof globalThis): HTMLElement | SVGElement | null {
    if (--remaining < 0) throw new Error("Selection too large");

    if (node.matches("script,style,noscript,template,[hidden]")) return null;
    const style = view.getComputedStyle(node);

    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")
      return null;

    if (node.matches(masked)) {
      const blank = doc.createElement("span");
      const box = node.getBoundingClientRect();
      blank.style.cssText =
        "display:inline-block;background:rgba(127,127,127,.23);border-radius:4px";
      blank.style.width = box.width + "px";
      blank.style.height = box.height + "px";

      return blank;
    }

    const svg = svgTags.has(node.localName);

    const copy = svg
      ? doc.createElementNS("http://www.w3.org/2000/svg", node.localName)
      : doc.createElement("div");

    if (svg) {
      for (const key of svgGeometry) {
        const value = node.getAttribute(key);

        if (value) copy.setAttribute(key, value);
      }
    }

    for (const key of appearance) {
      const value = style.getPropertyValue(key);

      if (value && !/url\s*\(/i.test(value)) copy.style.setProperty(key, value);
    }

    for (const child of node.childNodes) {
      if (child.nodeType === 3) copy.append(child.textContent ?? "");
      else if (child instanceof view.Element) {
        const rendered = paint(child, view);

        if (rendered) copy.append(rendered);
      }
    }

    return copy;
  }

  const root = isField ? paintField(element, win) : paint(element, win);

  if (!root) throw new Error("Selection hidden");
  Object.assign(root.style, {
    position: "relative",
    inset: "auto",
    transform: "none",
    margin: "0",
    boxSizing: "border-box",
    width: width + "px",
    height: height + "px",
  });

  if (root.style.display === "inline") root.style.display = "block";
  const holder = doc.createElement("div");
  holder.style.backgroundColor = backdrop(element, win);
  holder.style.padding = "8px";
  holder.style.overflow = "hidden";
  holder.append(root);
  const content = new win.XMLSerializer().serializeToString(holder);

  if (content.length > 1_000_000) throw new Error("Selection too large");

  const w = width + 16,
    h = height + 16;

  const scale = Math.min(2, 1440 / Math.max(w, h));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(w * scale)}" height="${Math.ceil(h * scale)}" viewBox="0 0 ${w} ${h}"><foreignObject width="100%" height="100%">${content}</foreignObject></svg>`;
}

export async function captureScreenshot(element: Element) {
  const svg = selectionSvg(element);
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  let timer: number | undefined;

  try {
    await Promise.race([
      image.decode(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("Capture timed out")), 5000);
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }

  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");

  if (!context) throw new Error("Canvas unavailable");
  context.drawImage(image, 0, 0);
  const png = canvas.toDataURL("image/png");

  if (!png.startsWith("data:image/png;base64,")) throw new Error("Screenshot unavailable");

  return png;
}
