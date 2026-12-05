import type { BridgeAppearancePayload } from "@omnyo/client-core/mobile-bridge";
import { setBackgroundColorAsync } from "expo-system-ui";
import type { BuiltInThemeId } from "@omnyo/domain";
import { VariableContextProvider } from "nativewind";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Appearance, useColorScheme } from "react-native";
import { getPreferencesStorage } from "@/lib/native/preferences-storage";
import {
  readLastAppearance,
  resolveNativeScheme,
  resolveThemeMode,
  writeLastAppearance,
  type ThemeMode,
  type ThemePreferenceStorage,
} from "./theme-preference";
import { buildThemeVars } from "./theme-vars";
import {
  androidThemes,
  nativeRadii,
  nativeThemes,
  type NativeThemeTokens,
} from "./theme.native";

export interface Theme {
  palette: BuiltInThemeId;
  mode: ThemeMode;
  tokens: NativeThemeTokens;
  radii: typeof nativeRadii;
  setAppearance: (appearance: BridgeAppearancePayload) => void;
}

const ThemeContext = createContext<Theme | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
  palette?: BuiltInThemeId;
}

export function ThemeProvider({
  children,
  palette = "default",
}: ThemeProviderProps) {
  const [store] = useState<ThemePreferenceStorage>(getPreferencesStorage);

  const [appearance, setAppearanceState] = useState(() =>
    readLastAppearance(store),
  );

  const systemScheme = useColorScheme();
  const mode = resolveThemeMode(appearance, systemScheme);
  const nativeScheme = resolveNativeScheme(appearance);

  useEffect(() => {
    Appearance.setColorScheme(nativeScheme);
  }, [nativeScheme]);

  const setAppearance = useCallback(
    (next: BridgeAppearancePayload) => {
      writeLastAppearance(store, next);
      setAppearanceState(next);
    },
    [store],
  );

  const tokens = (process.env.EXPO_OS === "ios" ? nativeThemes : androidThemes)[
    palette
  ][mode];

  const canvas =
    appearance?.scheme === mode ? appearance.canvas : tokens.canvas;

  useEffect(() => {
    void setBackgroundColorAsync(canvas).catch((error: unknown) => {
      console.warn("Could not update the native window background", error);
    });
  }, [canvas]);

  const vars = useMemo(() => buildThemeVars(tokens), [tokens]);

  const theme = useMemo<Theme>(
    () => ({
      palette,
      mode,
      tokens,
      radii: nativeRadii,
      setAppearance,
    }),
    [palette, mode, tokens, setAppearance],
  );

  return (
    <ThemeContext.Provider value={theme}>
      <VariableContextProvider value={vars}>{children}</VariableContextProvider>
    </ThemeContext.Provider>
  );
}

export function useTheme(): Theme {
  const theme = useContext(ThemeContext);

  if (!theme) {
    throw new Error("useTheme must be used inside <ThemeProvider>");
  }

  return theme;
}
