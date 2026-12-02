import { createContext } from "react";

export type TimelineImagePriority = "eager" | "lazy";

export const TimelineImagePriorityContext =
  createContext<TimelineImagePriority>("lazy");
