import { defineSplit } from "@/lib/define-split";
import { ThreadSearchPalettePlaceholder } from "./ThreadSearchPalettePlaceholder";
import type { ThreadSearchProps } from "./ThreadSearchPaletteMode";

export const ThreadSearchPaletteMode = defineSplit<ThreadSearchProps>({
  id: "thread-search-palette-mode",
  load: () =>
    import("./ThreadSearchPaletteMode").then(
      (module) => module.ThreadSearchPaletteMode,
    ),
  loading: (props) => <ThreadSearchPalettePlaceholder {...props} />,
});
