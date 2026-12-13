import { createContext } from "react";
import type { SelectedLineRange } from "@pierre/diffs";

export const DiffReviewLine = createContext<
  ((range: SelectedLineRange) => void) | undefined
>(undefined);
