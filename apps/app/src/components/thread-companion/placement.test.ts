import { describe, expect, it } from "vitest";
import {
  asideFitsBesideChat,
  resolveThreadCompanionPlacement,
} from "./placement";

describe("resolveThreadCompanionPlacement", () => {
  it.each([
    { compact: true, focused: true, asideFits: true, placement: "inline" },
    { compact: true, focused: false, asideFits: false, placement: "inline" },
    { compact: false, focused: true, asideFits: true, placement: "aside" },
    { compact: false, focused: false, asideFits: true, placement: "aside" },
    { compact: false, focused: true, asideFits: false, placement: "toolbar" },
    { compact: false, focused: false, asideFits: false, placement: null },
  ] as const)(
    "compact=$compact focused=$focused fits=$asideFits -> $placement",
    ({ placement, ...input }) => {
      expect(resolveThreadCompanionPlacement(input)).toBe(placement);
    },
  );
});

describe("asideFitsBesideChat", () => {
  it.each([
    { paneWidth: 1200, previouslyFits: false, fits: false },
    { paneWidth: 1424, previouslyFits: false, fits: false },
    { paneWidth: 1447, previouslyFits: false, fits: false },
    { paneWidth: 1448, previouslyFits: false, fits: true },
    { paneWidth: 2000, previouslyFits: false, fits: true },
    { paneWidth: 1424, previouslyFits: true, fits: true },
    { paneWidth: 1400, previouslyFits: true, fits: true },
    { paneWidth: 1399, previouslyFits: true, fits: false },
    { paneWidth: 1200, previouslyFits: true, fits: false },
  ])(
    "width=$paneWidth previouslyFits=$previouslyFits -> $fits",
    ({ paneWidth, previouslyFits, fits }) => {
      expect(asideFitsBesideChat(paneWidth, previouslyFits, 760)).toBe(fits);
    },
  );
});

it("sizes the aside against the saved chat width and excludes full width", () => {
  expect(asideFitsBesideChat(1523, false, 836)).toBe(false);
  expect(asideFitsBesideChat(1524, false, 836)).toBe(true);
  expect(asideFitsBesideChat(1475, true, 836)).toBe(false);
  expect(asideFitsBesideChat(1476, true, 836)).toBe(true);
  expect(asideFitsBesideChat(1808, false, 1120)).toBe(true);
  expect(asideFitsBesideChat(3000, true, "full")).toBe(false);
});
