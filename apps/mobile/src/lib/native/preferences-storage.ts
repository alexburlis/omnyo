import { createMMKV, type MMKV } from "react-native-mmkv";

let storage: MMKV | null = null;

export function getPreferencesStorage(): MMKV {
  if (storage !== null) return storage;
  storage = createMMKV({ id: "omnyo.preferences" });

  return storage;
}
