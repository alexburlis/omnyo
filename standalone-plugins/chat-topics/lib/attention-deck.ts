export interface DeckPlace {
  key: string;
  index: number;
}

export function deckIndex(keys: readonly string[], place: DeckPlace | null): number {
  if (keys.length === 0) return -1;

  if (place === null) return 0;
  const at = keys.indexOf(place.key);

  return at >= 0 ? at : Math.min(place.index, keys.length - 1);
}

export function nextDeckPlace(keys: readonly string[], index: number): DeckPlace | null {
  if (keys.length === 0) return null;
  const next = (index + 1) % keys.length;

  return { key: keys[next], index: next };
}

export function deckRootKey(
  items: readonly { key: string; nested: boolean }[],
  cursorKey: string | null,
): string | null {
  let at = cursorKey === null ? -1 : items.findIndex((item) => item.key === cursorKey);

  while (at > 0 && items[at].nested) at -= 1;

  return at < 0 || items[at].nested ? null : items[at].key;
}

export function windowedNav(
  threads: readonly { threadId: string; projectId: string }[],
): string | undefined {
  return threads.length === 0
    ? undefined
    : threads.map((thread) => `${thread.threadId}:${thread.projectId}`).join(" ");
}

interface DeckContent {
  title: string;
  detail: string | null;
}

const DECK_FRAME_HEIGHT = 104;

const TITLE_LINE = { height: 18, characters: 29, limit: 2 };

const DETAIL_LINE = { height: 17, characters: 33, limit: 3 };

function linesHeight(text: string, line: typeof TITLE_LINE): number {
  return line.height * Math.min(line.limit, Math.max(1, Math.ceil(text.length / line.characters)));
}

export function estimateDeckHeight({ title, detail }: DeckContent): number {
  return (
    DECK_FRAME_HEIGHT +
    linesHeight(title, TITLE_LINE) +
    (detail === null ? 0 : linesHeight(detail, DETAIL_LINE))
  );
}
