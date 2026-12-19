import { atom, useAtomValue } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { createNullableLocalStorageEnumStorage } from "./browser-storage";
import {
  registerSyncedUiPreference,
  scheduleUiPreferenceWrite,
} from "./ui-preferences/ui-preferences-sync";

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

registerSyncedUiPreference("interface.detail", {
  valueAtom: interfaceDetailPreferenceAtom,
});

export const interfaceDetailAtom = atom(
  (get) => get(interfaceDetailPreferenceAtom) ?? "detailed",
  (_get, set, detail: InterfaceDetail) => {
    set(interfaceDetailPreferenceAtom, detail);
    scheduleUiPreferenceWrite("interface.detail", detail);
  },
);

export function useMinimalist() {
  return useAtomValue(interfaceDetailAtom) === "minimalist";
}
