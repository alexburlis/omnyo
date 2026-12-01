import { isBuiltInThemeId, type BuiltInThemeId } from "@omnyo/domain";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useSystemConfig } from "@/data/system/system-queries";
import { getPreferencesStorage } from "@/lib/native/preferences-storage";
import { useAppRevealed } from "./LaunchSplash";
import { useProfiles } from "./ProfilesProvider";

const LAST_PALETTE_KEY = "omnyo.palette.last";

function readSavedPalette(): BuiltInThemeId {
  try {
    const saved = getPreferencesStorage().getString(LAST_PALETTE_KEY);

    return saved && isBuiltInThemeId(saved) ? saved : "default";
  } catch {
    return "default";
  }
}

const PaletteContext = createContext<
  ((palette: BuiltInThemeId) => void) | null
>(null);

export function PaletteProvider({
  children,
}: {
  children: (palette: BuiltInThemeId) => ReactNode;
}) {
  const [palette, setPaletteState] = useState<BuiltInThemeId>(readSavedPalette);

  const setPalette = useCallback((next: BuiltInThemeId) => {
    setPaletteState(next);

    try {
      getPreferencesStorage().set(LAST_PALETTE_KEY, next);
    } catch {}
  }, []);

  return (
    <PaletteContext.Provider value={setPalette}>
      {children(palette)}
    </PaletteContext.Provider>
  );
}

function usePaletteSetter(): (palette: BuiltInThemeId) => void {
  const setPalette = useContext(PaletteContext);

  if (!setPalette) {
    throw new Error("usePaletteSetter must be used inside <PaletteProvider>");
  }

  return setPalette;
}

function paletteFromThemeId(themeId: string): BuiltInThemeId {
  return isBuiltInThemeId(themeId) ? themeId : "default";
}

function ActiveServerPaletteSync() {
  const setPalette = usePaletteSetter();
  const config = useSystemConfig();
  const themeId = config.data?.appearance.themeId;
  useEffect(() => {
    if (themeId !== undefined) setPalette(paletteFromThemeId(themeId));
  }, [themeId, setPalette]);

  return null;
}

export function ServerPaletteSync() {
  const { connection } = useProfiles();
  const revealed = useAppRevealed();

  return revealed && connection?.client ? <ActiveServerPaletteSync /> : null;
}
