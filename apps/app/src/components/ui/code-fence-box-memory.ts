import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";
import { requestBrowserIdle } from "@/lib/plugin-frontend-boot-schedule";

/** Measured layout box of a rendered plugin code fence card. */
export interface CodeFenceBox {
  width: number;
  height: number;
  marginTop: number;
  marginBottom: number;
}

const codeFenceBoxSchema = z.object({
  width: z.number(),
  height: z.number(),
  marginTop: z.number(),
  marginBottom: z.number(),
});

const MESSAGE_LIMIT = 500;

const WIDTHS_PER_FENCE = 3;

const SAME_BOX_TOLERANCE_PX = 0.5;

const cache = createLastKnownCache({
  prefix: "omnyo.code-fence-boxes",
  version: "1",
  schema: z.object({
    seen: z.number(),
    fences: z.record(z.string(), z.array(codeFenceBoxSchema)),
  }),
});

type MessageBoxes = Readonly<Record<string, CodeFenceBox[]>>;

const boxesByMessage = new Map<string, MessageBoxes>();

const savedThisSession = new Set<string>();

let trimScheduled = false;

function messageBoxes(messageId: string): MessageBoxes {
  const known = boxesByMessage.get(messageId);

  if (known !== undefined) {
    boxesByMessage.delete(messageId);
    boxesByMessage.set(messageId, known);

    return known;
  }

  const stored = cache.read(cache.key(messageId))?.fences ?? {};

  rememberInMemory(messageId, stored);

  return stored;
}

function rememberInMemory(messageId: string, boxes: MessageBoxes): void {
  if (boxesByMessage.has(messageId)) boxesByMessage.delete(messageId);
  boxesByMessage.set(messageId, boxes);

  while (boxesByMessage.size > MESSAGE_LIMIT) {
    const oldest = boxesByMessage.keys().next().value;

    if (oldest === undefined) break;
    boxesByMessage.delete(oldest);
  }
}

function trimOldestMessages(): void {
  trimScheduled = false;
  const keys = cache.keys();

  if (keys.length <= MESSAGE_LIMIT) return;

  const oldestFirst = keys
    .map((key) => ({ key, seen: cache.read(key)?.seen ?? 0 }))
    .sort((left, right) => left.seen - right.seen);

  for (const { key } of oldestFirst.slice(0, keys.length - MESSAGE_LIMIT)) {
    cache.remove(key);
  }
}

function scheduleTrim(): void {
  if (trimScheduled) return;

  trimScheduled = true;
  requestBrowserIdle(trimOldestMessages);
}

function closeTo(left: number, right: number): boolean {
  return Math.abs(left - right) < SAME_BOX_TOLERANCE_PX;
}

function sameBox(left: CodeFenceBox, right: CodeFenceBox): boolean {
  return (
    closeTo(left.width, right.width) &&
    closeTo(left.height, right.height) &&
    closeTo(left.marginTop, right.marginTop) &&
    closeTo(left.marginBottom, right.marginBottom)
  );
}

/** Recalls the last recorded box for a fence at the matching column width. */
export function recallCodeFenceBox(
  messageId: string,
  offset: number,
  width: number,
): CodeFenceBox | null {
  const boxes = messageBoxes(messageId)[String(offset)] ?? [];

  return boxes.find((box) => closeTo(box.width, width)) ?? null;
}

/** Records a fence's settled box for its current column width in localStorage. */
export function rememberCodeFenceBox(
  messageId: string,
  offset: number,
  box: CodeFenceBox,
): void {
  const boxes = messageBoxes(messageId);
  const widths = boxes[String(offset)] ?? [];

  if (
    savedThisSession.has(messageId) &&
    widths[0] !== undefined &&
    sameBox(widths[0], box)
  ) {
    return;
  }

  const next = {
    ...boxes,
    [String(offset)]: [
      box,
      ...widths.filter((known) => !closeTo(known.width, box.width)),
    ].slice(0, WIDTHS_PER_FENCE),
  };

  rememberInMemory(messageId, next);
  savedThisSession.add(messageId);
  cache.write(cache.key(messageId), { seen: Date.now(), fences: next });
  scheduleTrim();
}

/** Measures an element's dimensions and collapsed vertical margins relative to siblings. */
export function measureCodeFenceBox(element: HTMLElement): CodeFenceBox | null {
  const rect = element.getBoundingClientRect();

  if (rect.width <= 0 || rect.height <= 0) return null;

  const previous = element.previousElementSibling?.getBoundingClientRect();
  const next = element.nextElementSibling?.getBoundingClientRect();

  return {
    width: rect.width,
    height: rect.height,
    marginTop:
      previous === undefined ? 0 : Math.max(0, rect.top - previous.bottom),
    marginBottom: next === undefined ? 0 : Math.max(0, next.top - rect.bottom),
  };
}

/** Clears in-memory and localStorage fence box caches for tests. */
export function resetCodeFenceBoxMemoryForTest(): void {
  boxesByMessage.clear();
  savedThisSession.clear();
  trimScheduled = false;
  cache.clear();
}
