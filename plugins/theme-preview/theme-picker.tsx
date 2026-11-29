import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useEffect, useState } from "react";
import { RADIUS_MD, v, type Computed, type Mode } from "./tokens";

export type ThemeSelection = { themeId: string; mode: Mode };

export type Swatch = {
  canvas: string | null;
  sidebar: string | null;
  card: string | null;
  primary: string | null;
  accent: string | null;
  foreground: string | null;
  fontSans: string | null;
  fontMono: string | null;
};

export type ThemeEntry = {
  id: string;
  name: string;
  light: Swatch | null;
  dark: Swatch | null;
};

export type Catalog = {
  activeThemeId: string | null;
  themes: ThemeEntry[];
  revision: number;
};

export const EMPTY_CATALOG: Catalog = {
  activeThemeId: null,
  themes: [],
  revision: 0,
};

let catalogSnapshot: Catalog = EMPTY_CATALOG;

export function readCatalogSnapshot(): Catalog {
  return catalogSnapshot;
}

export function commitCatalog(
  next: Catalog,
  update: (catalog: Catalog) => void,
): void {
  catalogSnapshot = next;
  update(next);
}

const CHIP_KEYS = ["sidebar", "canvas", "card", "primary", "accent"] as const;

function Chips({
  swatch,
  w = 13,
  h = 20,
}: {
  swatch: Swatch | null;
  w?: number;
  h?: number;
}) {
  return (
    <span style={{ display: "flex", gap: 3, flex: "none" }}>
      {CHIP_KEYS.map((key) => (
        <span
          key={key}
          title={`--${key === "accent" ? "file-accent" : key}: ${swatch?.[key] ?? "bundled with the app, not readable from disk"}`}
          style={{
            width: w,
            height: h,
            borderRadius: 3,
            flex: "none",
            background: swatch?.[key] ?? "transparent",
            boxShadow: `inset 0 0 0 1px ${swatch?.[key] ? v("border-hairline", v("border")) : v("border")}`,
            opacity: swatch?.[key] ? 1 : 0.35,
          }}
        />
      ))}
    </span>
  );
}

function ModeSwitch({
  mode,
  disabled,
  onPick,
}: {
  mode: Mode;
  disabled: boolean;
  onPick: (next: Mode) => void;
}) {
  return (
    <div
      data-tp-mode-switch=""
      role="group"
      aria-label="Colour mode"
      className="border-input"
      style={{
        display: "flex",
        gap: 2,
        padding: 2,
        borderRadius: RADIUS_MD,
        borderWidth: 1,
        borderStyle: "solid",
        flex: "none",
      }}
    >
      {(["light", "dark"] as const).map((option) => {
        const active = mode === option;

        return (
          <button
            key={option}
            type="button"
            data-tp-mode={option}
            aria-pressed={active}
            aria-label={option === "light" ? "Light mode" : "Dark mode"}
            title={option === "light" ? "Light mode" : "Dark mode"}
            disabled={disabled}
            onClick={() => onPick(option)}
            className={cn(
              "flex h-6 w-7 cursor-pointer items-center justify-center rounded-sm transition-colors",
              "hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active && "bg-accent text-accent-foreground",
              disabled && "cursor-not-allowed",
            )}
          >
            <HugeiconsIcon
              aria-hidden
              data-tp-mode-icon={option}
              icon={option === "light" ? Sun03Icon : Moon02Icon}
              className="size-4"
            />
          </button>
        );
      })}
    </div>
  );
}

export function ThemePicker({
  catalog,
  computed,
  mode,
  pendingSelection,
  selectionSlow,
  selectionFailed,
  onPick,
  onRetry,
}: {
  catalog: Catalog;
  computed: Computed;
  mode: Mode;
  pendingSelection: ThemeSelection | null;
  selectionSlow: boolean;
  selectionFailed: boolean;
  onPick: (themeId: string, mode: Mode) => void;
  onRetry: () => void;
}) {
  const displayThemeId = pendingSelection?.themeId ?? catalog.activeThemeId;
  const displayMode = pendingSelection?.mode ?? mode;

  const current =
    catalog.themes.find((theme) => theme.id === displayThemeId) ??
    catalog.themes[0];

  const diskSwatch = current
    ? displayMode === "dark"
      ? current.dark
      : current.light
    : null;

  const measured = (name: string): string | null => computed[name]?.rgb || null;

  const currentSwatch: Swatch | null =
    pendingSelection === null && current?.id === catalog.activeThemeId
      ? {
          canvas: diskSwatch?.canvas ?? measured("canvas"),
          sidebar: diskSwatch?.sidebar ?? measured("sidebar"),
          card: diskSwatch?.card ?? measured("card"),
          primary: diskSwatch?.primary ?? measured("primary"),
          accent: diskSwatch?.accent ?? measured("file-accent"),
          foreground: diskSwatch?.foreground ?? measured("foreground"),
          fontSans: diskSwatch?.fontSans ?? null,
          fontMono: diskSwatch?.fontMono ?? null,
        }
      : diskSwatch;

  const pending = pendingSelection !== null;
  const loading = catalog.themes.length === 0;

  const accessibleName = loading
    ? "Loading themes"
    : pending
      ? `${selectionSlow ? "Still applying" : "Applying"} ${current?.name ?? "theme"} ${displayMode}`
      : `${current?.name ?? "Theme"} ${displayMode}`;

  return (
    <div
      data-tp-theme-picker=""
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        gap: 4,
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      <div
        data-tp-theme-picker-row=""
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          minWidth: 0,
          width: "fit-content",
          maxWidth: "100%",
        }}
      >
        <Select
          value={current?.id ?? ""}
          onValueChange={(themeId) => onPick(themeId, displayMode)}
        >
          <SelectTrigger
            data-tp-theme-control=""
            aria-busy={pending}
            aria-label={accessibleName}
            disabled={pending || loading}
            className="h-8 min-w-36 gap-2 overflow-hidden text-sm disabled:opacity-100"
            style={{ width: "fit-content", maxWidth: "100%", flex: "1 1 auto" }}
          >
            <span
              style={{
                display: "flex",
                alignItems: "center",
                gap: 7,
                minWidth: 0,
                flex: "1 1 auto",
              }}
            >
              <Chips swatch={currentSwatch} w={6} h={11} />
              <span
                data-tp-theme-name=""
                style={{
                  overflow: "hidden",
                  whiteSpace: "nowrap",
                  textOverflow: "ellipsis",
                  minWidth: 0,
                  flex: "1 1 auto",
                }}
              >
                {loading ? "Loading themes…" : (current?.name ?? "Theme")}
              </span>
            </span>
          </SelectTrigger>
          <SelectContent align="end" className="w-56 max-w-[calc(100vw-24px)]">
            <SelectGroup>
              {catalog.themes.map((entry) => (
                <SelectItem
                  key={entry.id}
                  value={entry.id}
                  textValue={entry.name}
                >
                  <span
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      minWidth: 0,
                    }}
                  >
                    <Chips
                      swatch={displayMode === "dark" ? entry.dark : entry.light}
                      w={8}
                      h={14}
                    />
                    <span
                      style={{
                        minWidth: 0,
                        flex: 1,
                        fontSize: 12.5,
                        overflow: "hidden",
                        whiteSpace: "nowrap",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {entry.name}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <ModeSwitch
          mode={displayMode}
          disabled={pending || loading}
          onPick={(next) => {
            if (current) onPick(current.id, next);
          }}
        />
      </div>
      {pending && selectionSlow ? (
        <div
          role="status"
          style={{ fontSize: 10.5, color: v("muted-foreground") }}
        >
          Still applying…
        </div>
      ) : null}
      {selectionFailed ? (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 7,
            minHeight: 20,
            fontSize: 10.5,
            color: v("destructive-text", v("destructive")),
          }}
        >
          <span>Theme didn’t apply.</span>
          <button
            type="button"
            aria-label="Retry theme"
            onClick={onRetry}
            className="cursor-pointer rounded-sm underline underline-offset-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            style={{
              appearance: "none",
              border: 0,
              background: "none",
              padding: 0,
              color: "inherit",
              font: "inherit",
            }}
          >
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );
}

const MODE_KEY = "omnyo.theme";

export function useColorMode(): [Mode, (next: Mode) => void] {
  const read = (): Mode =>
    document.documentElement.classList.contains("dark") ? "dark" : "light";

  const [mode, setMode] = useState<Mode>(read);
  useEffect(() => {
    const mo = new MutationObserver(() => setMode(read()));
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => mo.disconnect();
  }, []);

  const set = (next: Mode) => {
    const previous = localStorage.getItem(MODE_KEY);
    localStorage.setItem(MODE_KEY, next);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: MODE_KEY,
        oldValue: previous,
        newValue: next,
        storageArea: localStorage,
      }),
    );
    document.documentElement.classList.toggle("dark", next === "dark");
    setMode(next);
  };

  return [mode, set];
}
