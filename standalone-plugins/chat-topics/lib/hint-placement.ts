export type HintSide = "right" | "above" | "below";

export interface HintPlacement {
  left: number;
  top: number;
  width: number;
  side: HintSide;
}

interface RowBox {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

interface ListBox {
  right: number;
  bottom: number;
}

const GAP = 8;

const WIDTH = 320;

const MIN_WIDTH = 200;

const ROOM_BELOW = 96;

export function placeHint(row: RowBox, list: ListBox, viewportWidth: number): HintPlacement {
  const left = list.right + GAP;
  const room = viewportWidth - left - GAP;

  if (room >= MIN_WIDTH) {
    return { left, top: row.top, width: Math.min(WIDTH, room), side: "right" };
  }

  const below = row.bottom + ROOM_BELOW < list.bottom;

  return {
    left: row.left,
    top: below ? row.bottom + 4 : row.top - 4,
    width: row.width,
    side: below ? "below" : "above",
  };
}
