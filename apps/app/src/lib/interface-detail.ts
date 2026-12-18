import { atom, useAtomValue } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { createNullableLocalStorageEnumStorage } from "./browser-storage";

export type InterfaceDetail = "minimalist" | "detailed";

export const interfaceDetailPreferenceAtom =
  atomWithStorage<InterfaceDetail | null>(
    "omnyo.interfaceDetail",
    null,
    createNullableLocalStorageEnumStorage(
      (value): value is InterfaceDetail =>
        value === "minimalist" || value === "detailed",
    ),
    { getOnInit: true },
  );

export const interfaceDetailAtom = atom(
  (get) => get(interfaceDetailPreferenceAtom) ?? "detailed",
  (_get, set, detail: InterfaceDetail) =>
    set(interfaceDetailPreferenceAtom, detail),
);

export function useMinimalist() {
  return useAtomValue(interfaceDetailAtom) === "minimalist";
}
