/** A key cap on the deck, in millimetres from the keyboard's centre line and the base's rear edge. */
export type Key = {
  x: number;
  z: number;
  width: number;
  depth: number;
  label: string;
  kind: "letter" | "pair" | "word" | "function" | "arrow" | "touch" | "blank";
  align: "left" | "right" | "center";
  mark?: string;
};

const PITCH = 19;

const GAP = 2.05;

const CAP = PITCH - GAP;

const UNITS = 14.5;

/** Where the first row of keys starts, measured from the rear edge of the base. */
export const KEYS_Z = 23;

export const KEYS_WIDTH = UNITS * PITCH - GAP;

export const KEYS_DEPTH = 6 * PITCH - GAP;

type Spec = readonly [units: number, label: string, mark?: string];

const letters = (row: string): Spec[] =>
  [...row].map((label) => [1, label] as const);

const pairs = (row: string): Spec[] =>
  row.split(" ").map((label) => [1, label] as const);

const ROWS: readonly (readonly Spec[])[] = [
  [
    [1.5, "esc"],
    ...Array.from({ length: 12 }, (_, index) => [1, `F${index + 1}`] as const),
    [1, "touch"],
  ],
  [...pairs("~` !1 @2 #3 $4 %5 ^6 &7 *8 (9 )0 _- +="), [1.5, "delete"]],
  [[1.5, "tab"], ...letters("QWERTYUIOP"), ...pairs("{[ }] |\\")],
  [
    [1.75, "caps lock"],
    ...letters("ASDFGHJKL"),
    ...pairs(":; \"'"),
    [1.75, "return"],
  ],
  [
    [2.25, "shift"],
    ...letters("ZXCVBNM"),
    ...pairs("<, >. ?/"),
    [2.25, "shift"],
  ],
  [
    [1, "fn"],
    [1, "control", "⌃"],
    [1, "option", "⌥"],
    [1.25, "command", "⌘"],
    [5, ""],
    [1.25, "command", "⌘"],
    [1, "option", "⌥"],
  ],
];

function kindOf(label: string): Key["kind"] {
  if (label === "") return "blank";

  if (label === "touch") return "touch";

  if (/^F\d+$/.test(label)) return "function";

  if (/^[a-z]/.test(label)) return "word";

  if (label.length === 1) return "letter";

  if (label.length === 2) return "pair";

  return "word";
}

/** The ANSI layout of the 16-inch MacBook Pro: six full-height rows and an inverted-T arrow cluster. */
export function layout(): Key[] {
  const keys: Key[] = [];
  const left = -KEYS_WIDTH / 2;
  let arrows = left;

  ROWS.forEach((row, rowIndex) => {
    let cursor = left;
    const z = KEYS_Z + rowIndex * PITCH + CAP / 2;

    row.forEach(([units, label, mark], index) => {
      const width = units * PITCH - GAP;
      const kind = kindOf(label);

      keys.push({
        x: cursor + width / 2,
        z,
        width,
        depth: CAP,
        label,
        kind,
        mark,
        align:
          kind !== "word"
            ? "center"
            : index < row.length / 2
              ? "left"
              : "right",
      });
      cursor += units * PITCH;
    });

    if (rowIndex === ROWS.length - 1) arrows = cursor;
  });

  const half = (CAP - 1.3) / 2;
  const rowZ = KEYS_Z + 5 * PITCH;
  const upper = rowZ + half / 2;
  const lower = rowZ + CAP - half / 2;
  const column = (index: number) => arrows + index * PITCH + CAP / 2;

  const arrow = (index: number, z: number, label: string): Key => ({
    x: column(index),
    z,
    width: CAP,
    depth: half,
    label,
    kind: "arrow",
    align: "center",
  });

  keys.push(
    arrow(0, lower, "left"),
    arrow(1, upper, "up"),
    arrow(1, lower, "down"),
    arrow(2, lower, "right"),
  );

  return keys;
}
