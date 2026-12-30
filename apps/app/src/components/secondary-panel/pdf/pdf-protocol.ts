import type { Source } from "./pdf-source";

export interface Match {
  page: number;
  start: number;
  end: number;
}

export interface Page {
  page: number;
  rotation: number;
  width: number;
  height: number;
  glyphs: Glyph[];
}

export interface Glyph {
  text: string;
  x: number;
  y: number;
  right: number;
  bottom: number;
}

export interface Tile {
  page: number;
  rotation: number;
  width: number;
  height: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PdfRequest =
  | { type: "open"; source: Source }
  | { type: "page"; page: number; rotation: number }
  | { type: "render"; id: number; tile: Tile }
  | { type: "search"; query: string; id: number };

export type PdfResponse =
  | { type: "ready"; pages: number }
  | { type: "page"; info: Page }
  | { type: "render"; id: number; tile: Tile; pixels: ArrayBuffer }
  | {
      type: "matches";
      id: number;
      matches: Match[];
      done: boolean;
      limited: boolean;
    }
  | { type: "error"; message: string };
