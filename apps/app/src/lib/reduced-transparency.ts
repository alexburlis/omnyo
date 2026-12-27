import { createBooleanPreferenceAtom } from "./browser-storage";

export const reducedTransparencyAtom = createBooleanPreferenceAtom(
  "omnyo.reducedTransparency",
  false,
);
