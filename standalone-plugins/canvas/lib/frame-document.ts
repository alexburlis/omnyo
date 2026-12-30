import { z } from "zod";
import type { Dataset } from "../source-contract";
import { canvasFrameStyles } from "./frame-styles";
import { frameValuesScript } from "./frame-values";

export const themeVariables = [
  "--background",
  "--foreground",
  "--muted",
  "--muted-foreground",
  "--card",
  "--card-foreground",
  "--border",
  "--attention",
  "--surface-recessed",
  "--primary",
  "--primary-foreground",
  "--success",
  "--warning",
  "--warning-text",
  "--ring",
  "--destructive",
  "--radius",
  "--font-sans",
  "--font-mono",
  "--motion-duration-fast",
];

function frameDataset(dataset: Dataset | null) {
  return dataset === null
    ? null
    : {
        sourceId: dataset.sourceId,
        columns: dataset.columns,
        rows: dataset.rows,
        provenance: dataset.provenance,
        revision: dataset.revision,
        capturedAt: dataset.capturedAt,
      };
}

export function frameData(
  dataset: Dataset | null,
  sources: Readonly<Record<string, Dataset | null>> = {},
): string {
  return JSON.stringify({
    data: frameDataset(dataset),
    sources: Object.fromEntries(
      Object.entries(sources).map(([id, entry]) => [id, frameDataset(entry)]),
    ),
  })
    .replace(/</gu, "\\u003c")
    .replaceAll(String.fromCharCode(0x2028), "\\u2028")
    .replaceAll(String.fromCharCode(0x2029), "\\u2029");
}

const frameDocCache = new Map<string, { doc: string; bytes: number }>();

const maxFrameDocCache = 32;

const maxFrameDocCacheBytes = 4 * 1024 * 1024;

let frameDocCacheBytes = 0;

function fnv1aHash(value: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash >>> 0;
}

function frameDocumentCacheKey(
  scheme: string,
  canvasNavigation: boolean,
  declarations: string,
  html: string,
  data: string | null,
): string {
  const payload = data ?? "";

  const h1 = fnv1aHash(
    `${scheme}\0${canvasNavigation ? "1" : "0"}\0${declarations}\0${html}\0${payload}`,
    0x811c9dc5,
  );

  const h2 = fnv1aHash(`${payload}\0${html}\0${declarations}\0${scheme}`, 0x9e3779b9);

  return `${h1.toString(36)}-${h2.toString(36)}:${declarations.length}:${html.length}:${payload.length}`;
}

export const interactiveTarget =
  "a, button, input, textarea, select, video, [contenteditable], [role='button']";

export function frameDocument(
  html: string,
  variables: ReadonlyMap<string, string>,
  colorScheme: string,
  canvasNavigation = false,
  data: string | null = null,
): string {
  const declarations = [...variables]
    .map(([name, value]) => `${name}:${value.replace(/[<>;{}]/gu, "")};`)
    .join("");

  const scheme = /^(?:light|dark)(?: (?:light|dark))?$/u.test(colorScheme) ? colorScheme : "normal";
  const cacheKey = frameDocumentCacheKey(scheme, canvasNavigation, declarations, html, data);
  const cached = frameDocCache.get(cacheKey);

  if (cached !== undefined) {
    frameDocCache.delete(cacheKey);
    frameDocCache.set(cacheKey, cached);

    return cached.doc;
  }

  const aliases =
    "--brand:var(--canvas-accent,var(--primary));--chart-1:var(--canvas-accent,var(--primary));--chart-2:var(--success);--chart-3:var(--warning);--chart-4:var(--destructive);--chart-5:var(--attention);--chart-6:var(--muted-foreground);";

  const navigationCss = canvasNavigation
    ? "html,body{touch-action:pan-x pan-y;overscroll-behavior:none;}"
    : "";

  const navigation = canvasNavigation
    ? `addEventListener("pointerdown",function(event){if(event.button!==1)return;event.preventDefault();event.stopImmediatePropagation();parent.postMessage({canvasFramePan:{clientX:event.clientX,clientY:event.clientY}},"*");},true);addEventListener("auxclick",function(event){if(event.button===1){event.preventDefault();event.stopImmediatePropagation();}},true);let pointerRevision=0;addEventListener("pointermove",function(event){if(event.movementX!==0||event.movementY!==0)pointerRevision+=1;});addEventListener("wheel",function(event){const control=event.target instanceof Element?event.target.closest("select,textarea,[contenteditable]:not([contenteditable='false'])"):null;if(event.defaultPrevented||(control&&(control.scrollHeight>control.clientHeight+1||control.scrollWidth>control.clientWidth+1))||(event.target instanceof Element&&event.target.closest("input[type='number']:focus")))return;event.preventDefault();parent.postMessage({canvasFrameWheel:{deltaX:event.deltaX,deltaY:event.deltaY,deltaMode:event.deltaMode,clientX:event.clientX,clientY:event.clientY,pointerRevision:pointerRevision,ctrlKey:event.ctrlKey,metaKey:event.metaKey,shiftKey:event.shiftKey,wheelDeltaX:Number.isFinite(event.wheelDeltaX)?event.wheelDeltaX:undefined,wheelDeltaY:Number.isFinite(event.wheelDeltaY)?event.wheelDeltaY:undefined}},"*")},{passive:false});`
    : "";

  const engagement = `
    addEventListener("click",function(event){
      if(event.isTrusted && event.button===0 && !event.defaultPrevented &&
        !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey &&
        event.target instanceof Element && !event.target.closest("${interactiveTarget}"))
        parent.postMessage({canvasFrameClick:true},"*");
    });
    addEventListener("pointerover",function(event){
      if(event.isTrusted&&event.pointerType==="mouse"&&event.relatedTarget===null)
        parent.postMessage({canvasFrameEngaged:true},"*");
    });
    addEventListener("pointerdown",function(event){
      if(event.isTrusted&&event.button===0)
        parent.postMessage({canvasFrameEngaged:true},"*");
    },true);
  `;

  const selectionScript = `<script>(function(){const callbacks=new Map();function send(input){const post=()=>parent.postMessage({canvasFrameSelection:input},"*");if(document.readyState==="complete")post();else addEventListener("load",post,{once:true});}window.canvasSelection={set(channel,value){send({type:"set",channel,value});},subscribe(channel,callback){if(typeof callback!=="function"||(!callbacks.has(channel)&&callbacks.size>=32))return;callbacks.set(channel,callback);send({type:"subscribe",channel});}};addEventListener("message",(event)=>{if(event.source!==parent)return;const selection=event.data?.canvasSelection;if(selection)callbacks.get(selection.channel)?.(selection.value);});})();</script>`;

  const dataScript =
    data === null
      ? ""
      : `<script>(function(bound){window.canvasData=bound.data;window.canvasSources=bound.sources;})(${data});</script>`;

  const doc = `<!doctype html><html><head><meta charset="utf-8"><style>:root{color-scheme:${scheme};${declarations}${aliases}}${canvasFrameStyles}${navigationCss}</style>${dataScript}${selectionScript}<script>${frameValuesScript}</script></head><body>${html}<script>(function(){let layoutRetries=0;let lastH=-1;let lastOx=false;let lastOy=false;let lastText="";function post(){const body=document.body;const box=body.getBoundingClientRect();if(innerWidth===0||box.width===0){if(layoutRetries<50){layoutRetries+=1;setTimeout(post,40);}return;}const styles=getComputedStyle(body);const height=Math.max(1,Math.ceil(Math.max(body.scrollHeight,box.height)+parseFloat(styles.marginTop)+parseFloat(styles.marginBottom)));const ox=document.documentElement.scrollWidth>innerWidth+1;const oy=document.documentElement.scrollHeight>innerHeight+1;const text=body.innerText.slice(0,3500);if(height===lastH&&ox===lastOx&&oy===lastOy&&text===lastText)return;lastH=height;lastOx=ox;lastOy=oy;lastText=text;parent.postMessage({canvasFrameHeight:height,canvasFrameReport:{text:text,overflowX:ox,overflowY:oy}},"*")}new ResizeObserver(post).observe(document.body);addEventListener("load",post);addEventListener("resize",post);post();addEventListener("click",function(event){const anchor=event.target instanceof Element?event.target.closest("a[href]"):null;const href=anchor&&anchor.getAttribute("href");if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||!href||!href.startsWith("#canvas-node-"))return;event.preventDefault();parent.postMessage({canvasFrameNavigate:href.slice(13)},"*");});${engagement}${navigation}})()</script></body></html>`;

  const docBytes = doc.length * 2;
  const previous = frameDocCache.get(cacheKey);

  if (previous !== undefined) {
    frameDocCacheBytes -= previous.bytes;
    frameDocCache.delete(cacheKey);
  }

  frameDocCache.set(cacheKey, { doc, bytes: docBytes });
  frameDocCacheBytes += docBytes;

  while (
    frameDocCache.size > maxFrameDocCache ||
    (frameDocCache.size > 1 && frameDocCacheBytes > maxFrameDocCacheBytes)
  ) {
    const oldestKey = frameDocCache.keys().next().value;

    if (oldestKey === undefined) break;
    const oldest = frameDocCache.get(oldestKey);
    frameDocCacheBytes -= oldest?.bytes ?? 0;
    frameDocCache.delete(oldestKey);
  }

  return doc;
}

export const frameReportSchema = z.object({
  text: z.string().max(3500),
  overflowX: z.boolean(),
  overflowY: z.boolean(),
});

export const frameRenderMessage = z.object({ canvasFrameReport: frameReportSchema });

export const frameValuesMessage = z.object({
  canvasFrameValues: z.array(z.tuple([z.string().min(1).max(84), z.string().max(200)])).max(64),
});

export const canvasNavigationTarget = z.string().min(1).max(200);

export const frameNavigationMessage = z.object({ canvasFrameNavigate: canvasNavigationTarget });

const selectionChannel = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u);

export const frameSelectionMessage = z.object({
  canvasFrameSelection: z.discriminatedUnion("type", [
    z.object({ type: z.literal("subscribe"), channel: selectionChannel }),
    z.object({
      type: z.literal("set"),
      channel: selectionChannel,
      value: z.string().max(160).nullable(),
    }),
  ]),
});

export const frameHeightMessage = z.object({ canvasFrameHeight: z.number().finite().positive() });

export const framePanMessage = z.object({
  canvasFramePan: z.object({ clientX: z.number().finite(), clientY: z.number().finite() }),
});

export const frameWheelMessage = z.object({
  canvasFrameWheel: z.object({
    deltaX: z.number().finite(),
    deltaY: z.number().finite(),
    deltaMode: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    clientX: z.number().finite(),
    clientY: z.number().finite(),
    pointerRevision: z.number().int().nonnegative(),
    ctrlKey: z.boolean(),
    metaKey: z.boolean(),
    shiftKey: z.boolean(),
    wheelDeltaX: z.number().finite().optional(),
    wheelDeltaY: z.number().finite().optional(),
  }),
});
