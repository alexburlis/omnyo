import { atom, useAtomValue } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { parseUiPreferenceValue, type UiPreferenceValue } from "@omnyo/domain";
import {
  createJsonLocalStorage,
  createNullableLocalStorageEnumStorage,
} from "./browser-storage";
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

type Options = UiPreferenceValue<"interface.options">;

export type InterfaceOption = keyof Options;

export const interfaceGroups = {
  Sidebar: {
    usage: "Show account usage",
    presence: "Show Team Chat presence",
    apps: "Keep the app strip expanded",
    machines: "Show Machines even when healthy",
    feedback: "Show feedback in the footer",
    chatAge: "Show timestamps on inactive chats",
    chatContext: "Show running chat context",
    chatStep: "Show the current chat step",
  },
  Workspace: {
    header: "Show actions in the chat header",
    gitNumber: "Show the pull request number beside changes",
    gitStatus: "Show pull request status",
  },
  Composer: {
    autoFocus: "Focus the composer when opening a chat",
    contextUsage: "Show context usage below the warning threshold",
    idleDetails: "Show thread details in the collapsed composer",
    idleTerminal: "Show the terminal button in the collapsed composer",
    composer: "Keep the composer expanded",
    machineName: "Show the default machine name",
    workingTime: "Show elapsed time while working",
  },
  Timeline: {
    liveSteps: "Expand live steps automatically",
    stepGroups: "Show routine steps separately",
    stepTime: "Show individual step timing",
    turnTime: "Show turn duration instead of a short summary",
    changes: "Show lines added and removed",
    completedAt: "Show completion time",
  },
} as const;

export type InterfaceGroup = keyof typeof interfaceGroups;

export const optionLabels = {
  ...interfaceGroups.Sidebar,
  ...interfaceGroups.Workspace,
  ...interfaceGroups.Composer,
  ...interfaceGroups.Timeline,
} satisfies Record<InterfaceOption, string>;

const optionsAtom = atomWithStorage<Options>(
  "omnyo.interfaceOptions",
  {},
  createJsonLocalStorage<Options>(
    (value): value is Options =>
      parseUiPreferenceValue("interface.options", value).success,
  ),
  { getOnInit: true },
);

registerSyncedUiPreference("interface.options", { valueAtom: optionsAtom });

export const appStripDisclosedAtom = atom(false);

export const interfaceDetailAtom = atom(
  (get) => get(interfaceDetailPreferenceAtom) ?? "detailed",
  (_get, set, detail: InterfaceDetail) => {
    set(interfaceDetailPreferenceAtom, detail);
    set(optionsAtom, {});
    set(appStripDisclosedAtom, false);
    scheduleUiPreferenceWrite("interface.detail", detail);
    scheduleUiPreferenceWrite("interface.options", {});
  },
);

export const pendingPresetAtom = atom<InterfaceDetail | null>(null);

function presetValue(key: InterfaceOption, detail: InterfaceDetail) {
  return (
    key === "apps" ||
    key === "usage" ||
    key === "presence" ||
    detail === "detailed"
  );
}

export const customizedAtom = atom((get) => {
  const detail = get(interfaceDetailAtom);
  const options = get(optionsAtom);

  return (Object.keys(options) as InterfaceOption[]).some(
    (key) => options[key] !== presetValue(key, detail),
  );
});

function optionAtom(key: InterfaceOption) {
  return atom(
    (get) =>
      get(optionsAtom)[key] ?? presetValue(key, get(interfaceDetailAtom)),
    (get, set, enabled: boolean) => {
      const update = (previous: Options) => ({ ...previous, [key]: enabled });

      if (key === "apps") set(appStripDisclosedAtom, false);
      set(optionsAtom, update(get(optionsAtom)));
      scheduleUiPreferenceWrite("interface.options", update);
    },
  );
}

const options = new Map(
  (Object.keys(optionLabels) as InterfaceOption[]).map(
    (key) => [key, optionAtom(key)] as const,
  ),
);

export function interfaceOptionAtom(key: InterfaceOption) {
  return options.get(key)!;
}

export function useInterfaceOption(key: InterfaceOption) {
  return useAtomValue(interfaceOptionAtom(key));
}

export const minimalistLiveActivityAtom = atom(
  (get) =>
    get(interfaceDetailAtom) === "minimalist" &&
    !get(interfaceOptionAtom("liveSteps")) &&
    !get(interfaceOptionAtom("stepGroups")),
);
