import { parseDirectiveAttributeBody } from "./directive-attributes.js";
import { requireRelativePreviewFile } from "./preview-path.js";

export { localAssetPath, visitLocalAssets } from "./assets.js";

export { previewKind } from "./preview-path.js";

export const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

const DIRECTIVE_LINE = /^\s*::inline-vis(?:\{(.*)\}|\[(.*)\])\s*$/;

export function* previewBlocks(lines: string[]) {
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index] ?? "";
    const open = FENCE_OPEN.exec(text);

    if (open !== null) {
      const marker = open[1]!;
      const info = (open[2] ?? "").trim();

      if (marker.startsWith("`") && info.includes("`")) continue;

      const close = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}\\s*$`);

      let end = index + 1;

      while (end < lines.length && !close.test(lines[end] ?? "")) end += 1;
      yield { kind: "fence", index, end, marker, info } as const;
      index = end;
    } else if (text.includes("::inline-vis")) {
      const match = DIRECTIVE_LINE.exec(text);
      yield {
        kind: "directive",
        index,
        body: match?.[1] ?? match?.[2],
      } as const;
    }
  }
}

export function* threadPreviewFiles(markdown: string) {
  if (!markdown.includes("::inline-vis")) return;

  for (const block of previewBlocks(markdown.split(/\r?\n/))) {
    if (block.kind !== "directive" || !block.body) continue;
    const attributes = parseDirectiveAttributeBody(block.body, true);

    if (attributes?.source !== "thread-storage") continue;

    try {
      yield requireRelativePreviewFile(attributes.file);
    } catch {
      continue;
    }
  }
}
