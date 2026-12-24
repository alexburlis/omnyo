export const FRAME_MIN_HEIGHT = 80;

export const FRAME_MAX_HEIGHT = 2000;

export const FRAME_HEIGHT_BEFORE_FIRST_REPORT = 224;

export const MAX_FENCE_CHARACTERS = 64 * 1024;

export interface FrameTheme {
  appearance: "light" | "dark";
  variables: Readonly<Record<string, string>>;
}

type VariableFromAppToken = readonly [variable: string, appToken: string];

const APP_VARIABLES: readonly VariableFromAppToken[] = [
  ["--background", "--background"],
  ["--foreground", "--foreground"],
  ["--muted", "--muted"],
  ["--muted-foreground", "--muted-foreground"],
  ["--subtle-foreground", "--subtle-foreground"],
  ["--card", "--card"],
  ["--card-foreground", "--foreground"],
  ["--popover", "--popover"],
  ["--popover-foreground", "--popover-foreground"],
  ["--primary", "--primary"],
  ["--primary-foreground", "--primary-foreground"],
  ["--secondary", "--secondary"],
  ["--secondary-foreground", "--secondary-foreground"],
  ["--accent", "--accent"],
  ["--accent-foreground", "--accent-foreground"],
  ["--border", "--border"],
  ["--input", "--input"],
  ["--ring", "--ring"],
  ["--surface-raised", "--surface-raised-solid"],
  ["--surface-recessed", "--surface-recessed-solid"],
  ["--brand", "--timeline-accent"],
  ["--destructive", "--destructive"],
  ["--destructive-foreground", "--destructive-foreground"],
  ["--destructive-text", "--destructive-text"],
  ["--warning", "--warning"],
  ["--warning-text", "--warning-text"],
  ["--success", "--success"],
  ["--attention", "--attention"],
  ["--diff-added", "--diff-added"],
  ["--diff-removed", "--diff-removed"],
  ["--shadow-xs", "--shadow-xs"],
  ["--shadow-sm", "--shadow-sm"],
  ["--shadow-md", "--shadow-md"],
  ["--shadow-lg", "--shadow-lg"],
  ["--radius", "--radius"],
  ["--font-sans", "--font-sans"],
  ["--font-mono", "--font-mono"],
  ["--chart-1", "--timeline-accent"],
];

export const FRAME_THEME_TOKENS = APP_VARIABLES;

const CHART_SERIES_AFTER_THE_ACCENT = {
  light: ["#0d9488", "#d97706", "#9333ea", "#e11d48", "#65a30d"],
  dark: ["#2dd4bf", "#fbbf24", "#c084fc", "#fb7185", "#a3e635"],
};

export function frameTheme(
  appearance: FrameTheme["appearance"],
  readToken: (name: string) => string,
): FrameTheme {
  const variables: Record<string, string> = {};

  for (const [name, token] of FRAME_THEME_TOKENS) {
    const value = readToken(token).trim();

    if (value.length > 0) variables[name] = value;
  }

  const chatBackground =
    appearance === "dark" ? readToken("--chat-background").trim() : "";

  if (chatBackground) variables["--background"] = chatBackground;

  CHART_SERIES_AFTER_THE_ACCENT[appearance].forEach((color, index) => {
    variables[`--chart-${index + 2}`] = color;
  });

  return { appearance, variables };
}

export function frameThemesEqual(left: FrameTheme, right: FrameTheme): boolean {
  const names = Object.keys(left.variables);

  return (
    left.appearance === right.appearance &&
    names.length === Object.keys(right.variables).length &&
    names.every((name) => left.variables[name] === right.variables[name])
  );
}

const HOST_CONTEXT_CHANGED_METHOD = "ui/notifications/host-context-changed";

const OPEN_LINK_METHOD = "ui/open-link";

const SIZE_CHANGED_METHOD = "ui/notifications/size-changed";

const SCROLL_INPUT_METHOD = "omnyo/notifications/scroll-input";

export function frameThemeMessage(theme: FrameTheme) {
  return {
    jsonrpc: "2.0" as const,
    method: HOST_CONTEXT_CHANGED_METHOD,
    params: { theme: theme.appearance, styles: { variables: theme.variables } },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function field(value: unknown, name: string): unknown {
  return isRecord(value) ? value[name] : undefined;
}

const FRAME_MENU_METHOD = "ui/context-menu";

export function readFrameContextMenu(data: unknown) {
  if (
    field(data, "jsonrpc") !== "2.0" ||
    field(data, "method") !== FRAME_MENU_METHOD
  )
    return;
  const params = field(data, "params");
  const x = field(params, "x");
  const y = field(params, "y");

  if (
    typeof x === "number" &&
    Number.isFinite(x) &&
    x >= 0 &&
    typeof y === "number" &&
    Number.isFinite(y) &&
    y >= 0
  )
    return { x, y };
}

export function readFrameContentHeight(data: unknown): number | undefined {
  if (field(data, "jsonrpc") !== "2.0") return undefined;

  if (field(data, "method") !== SIZE_CHANGED_METHOD) return undefined;
  const height = field(field(data, "params"), "height");

  return typeof height === "number" && Number.isFinite(height) && height > 0
    ? height
    : undefined;
}

export function readFrameContentWidth(data: unknown): number | undefined {
  if (readFrameContentHeight(data) === undefined) return undefined;
  const width = field(field(data, "params"), "width");

  return typeof width === "number" && Number.isFinite(width) && width >= 0
    ? width
    : undefined;
}

export type FrameScrollInput =
  | { kind: "wheel"; deltaY: number }
  | { kind: "touch" };

export function readFrameScrollInput(
  data: unknown,
): FrameScrollInput | undefined {
  if (field(data, "jsonrpc") !== "2.0") return undefined;

  if (field(data, "method") !== SCROLL_INPUT_METHOD) return undefined;
  const params = field(data, "params");
  const kind = field(params, "kind");

  if (kind === "touch") return { kind };

  const deltaY = field(params, "deltaY");

  return kind === "wheel" &&
    typeof deltaY === "number" &&
    Number.isFinite(deltaY)
    ? { kind, deltaY }
    : undefined;
}

export function readFrameLinkRequest(
  data: unknown,
): { id: string | number; url: string } | undefined {
  if (field(data, "jsonrpc") !== "2.0") return undefined;

  if (field(data, "method") !== OPEN_LINK_METHOD) return undefined;
  const id = field(data, "id");
  const url = field(field(data, "params"), "url");

  if (typeof id !== "string" && typeof id !== "number") return undefined;

  return typeof url === "string" && /^https?:\/\//i.test(url)
    ? { id, url }
    : undefined;
}

export function frameResult(id: string | number) {
  return { jsonrpc: "2.0" as const, id, result: {} };
}

export function clampFrameHeight(height: number): number {
  return Math.min(
    FRAME_MAX_HEIGHT,
    Math.max(FRAME_MIN_HEIGHT, Math.round(height)),
  );
}

export function frameHeight(input: {
  requested: number | null;
  contentHeight: number | undefined;
  remembered: number | undefined;
}): number {
  const { requested, contentHeight, remembered } = input;
  const fitted = contentHeight ?? remembered;

  if (fitted === undefined) {
    return clampFrameHeight(requested ?? FRAME_HEIGHT_BEFORE_FIRST_REPORT);
  }

  return clampFrameHeight(Math.min(fitted, requested ?? FRAME_MAX_HEIGHT));
}

const SCROLLS_WITHOUT_A_SCROLLBAR =
  "html{scrollbar-width:none}html::-webkit-scrollbar{display:none}";

const FOCUS_OUTLINE_INSIDE_THE_ELEMENT =
  ":where(:focus-visible){outline:2px solid var(--ring)}:focus-visible{outline-width:2px!important;outline-offset:-2px!important}";

const BASE_CSS =
  "html{color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}" +
  "body{margin:0}code,kbd,pre,samp{font-family:var(--font-mono)}" +
  SCROLLS_WITHOUT_A_SCROLLBAR +
  FOCUS_OUTLINE_INSIDE_THE_ELEMENT;

const withoutCssTerminators = (value: string) => value.replace(/[;{}<>]/g, "");

function rootRule(theme: FrameTheme): string {
  const declarations = Object.entries(theme.variables)
    .filter(([name]) => /^--[a-z0-9-]+$/.test(name))
    .map(([name, value]) => `${name}:${withoutCssTerminators(value)};`)
    .join("");

  return `:root{color-scheme:${theme.appearance};${declarations}}`;
}

const BOOTSTRAP_SCRIPT = `(function(){var s=document.getElementById("omnyo-theme"),p=window.parent,n=0;if(!s||p===window)return;var methods=document.getElementById("omnyo-bootstrap").dataset,b=methods.baseCss;function a(t){if(!t||typeof t!=="object"||!t.variables||typeof t.variables!=="object")return;var c=":root{color-scheme:"+(t.appearance==="light"?"light":"dark")+";";for(var k in t.variables){if(/^--[a-z0-9-]+$/.test(k))c+=k+":"+String(t.variables[k]).replace(/[;{}<>]/g,"")+";";}s.textContent=c+"}"+b;}window.addEventListener("message",function(e){var d=e.data,q=d&&d.params;if(e.source===p&&d&&d.jsonrpc==="2.0"&&d.method===methods.theme&&q&&q.styles)a({appearance:q.theme,variables:q.styles.variables});});
document.addEventListener("click",function(e){var l=e.isTrusted?e.composedPath().find(function(t){return t&&t.matches&&t.matches("a[href]");}):null,u;if(!l)return;var r=l.getAttribute("href");if(r.charAt(0)==="#"){e.preventDefault();location.hash=r;return;}try{u=new URL(r,document.baseURI);}catch(x){return;}e.preventDefault();if(!/^https?:$/.test(u.protocol))return;p.postMessage({jsonrpc:"2.0",id:"omnyo-link-"+(++n),method:methods.link,params:{url:u.href}},"*");},true);
var h=-1,W=-1,v=0,t=0,x=null,m=function(){if(!(window.innerWidth>0))return;var r=document.documentElement,c=Math.ceil(r.getBoundingClientRect().height),w=r.scrollHeight,y=window.innerHeight;if(w>r.clientHeight&&w>c)c=w;if(y!==v){if(h>0&&c>h&&c-y===h-v){if(++t>1)x=c-y;}else t=0;v=y;}if(x!==null&&c-y===x)return;x=null;var z=window.innerWidth;if(c===h&&z===W)return;h=c;W=z;p.postMessage({jsonrpc:"2.0",method:methods.size,params:{height:c,width:z}},"*");},o;if(window.ResizeObserver){o=new ResizeObserver(function(){m();});o.observe(document.documentElement);}window.addEventListener("resize",m);document.addEventListener("DOMContentLoaded",function(){if(o&&document.body)o.observe(document.body);m();});window.addEventListener("load",m);
var g=function(q){p.postMessage({jsonrpc:"2.0",method:methods.scroll,params:q},"*");};window.addEventListener("wheel",function(e){g({kind:"wheel",deltaY:e.deltaY});},{passive:true});window.addEventListener("touchmove",function(){g({kind:"touch"});},{passive:true});})();`;

const attribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const ASSET_ORIGIN = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i;

export function frameContentSecurityPolicy(assetOrigin?: string): string {
  const origin =
    assetOrigin !== undefined && ASSET_ORIGIN.test(assetOrigin)
      ? assetOrigin
      : undefined;

  const assets = origin === undefined ? "" : ` ${origin}`;

  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' data: blob: https:${assets}`,
    `style-src 'unsafe-inline' data: https:${assets}`,
    `img-src data: blob: https:${assets}`,
    `font-src data: https:${assets}`,
    `media-src data: blob: https:${assets}`,
    `base-uri ${origin ?? "'none'"}`,
    "form-action 'none'",
  ].join("; ");
}

export interface FrameDocumentOptions {
  theme: FrameTheme;
  baseHref?: string;
  assetOrigin?: string;
}

const FILE_MENU_SCRIPT = `
window.addEventListener("contextmenu", function(event) {
  if (event.defaultPrevented || event.target.closest?.("input,textarea,select,a,[contenteditable]") || window.getSelection()?.toString()) return;
  event.preventDefault();
  window.parent.postMessage({jsonrpc:"2.0",method:"${FRAME_MENU_METHOD}",params:{x:event.clientX,y:event.clientY}}, "*");
});
`;

export function frameDocument(
  html: string,
  options: FrameDocumentOptions,
): string {
  const markup = [
    `<meta http-equiv="Content-Security-Policy" content="${attribute(frameContentSecurityPolicy(options.assetOrigin))}">`,
    options.baseHref === undefined
      ? ""
      : `<base href="${attribute(options.baseHref)}">`,
    `<style id="omnyo-theme">${rootRule(options.theme)}${BASE_CSS}</style>`,
    `<script id="omnyo-bootstrap" data-base-css="${attribute(BASE_CSS)}" data-theme="${attribute(HOST_CONTEXT_CHANGED_METHOD)}" data-link="${attribute(OPEN_LINK_METHOD)}" data-size="${attribute(SIZE_CHANGED_METHOD)}" data-scroll="${attribute(SCROLL_INPUT_METHOD)}">${BOOTSTRAP_SCRIPT}${options.baseHref === undefined ? "" : FILE_MENU_SCRIPT}</script>`,
  ].join("");

  return `<!doctype html>${markup}${html}`;
}
