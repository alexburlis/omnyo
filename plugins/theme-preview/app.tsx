import {
  definePluginApp,
  experimental_useAppNavigate,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Frame, type View } from "./mock-frame";
import {
  contentInsetForWidth,
  layoutBandForWidth,
  SURFACE_RAIL_WIDTH,
  type LayoutBand,
} from "./responsive-layout";
import type { rpcContract } from "./server";
import {
  ComponentsSection,
  OverlaySpecimens,
  PreviewSection,
  StageRail,
  StyleSheetSection,
} from "./specimens";
import { MOCK_VIEWS } from "./taxonomy";
import {
  commitCatalog,
  readCatalogSnapshot,
  ThemePicker,
  useColorMode,
  type Catalog,
  type ThemeSelection,
} from "./theme-picker";
import { LatestRequest } from "./theme-utils";
import {
  ALL_TOKENS,
  SANS,
  space,
  useComputedTokens,
  useResolvedRadii,
  v,
  type Mode,
} from "./tokens";

const VIEWS = MOCK_VIEWS.map((view) => view.id);

const VIEW_LABEL = Object.fromEntries(
  MOCK_VIEWS.map((view) => [view.id, view.label]),
) as Record<View, string>;

const STUDIO_MAX_WIDTH = 1600;

const CLIENT_RPC_TIMEOUT_MS = 20_000;

function withRpcTimeout<T>(operation: Promise<T>, label: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(
      () =>
        reject(
          new Error(
            `${label} timed out after ${CLIENT_RPC_TIMEOUT_MS / 1000} seconds`,
          ),
        ),
      CLIENT_RPC_TIMEOUT_MS,
    );
  });

  return Promise.race([operation, deadline]).finally(() => {
    if (timeout !== undefined) clearTimeout(timeout);
  });
}

function PreviewPage({ subPath }: { subPath: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [mode, setMode] = useColorMode();
  const navigate = experimental_useAppNavigate();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(0);

  const [layout, setLayout] = useState<{ band: LayoutBand; width: number }>({
    band: "mobile",
    width: 0,
  });

  const [catalog, setCatalog] = useState<Catalog>(readCatalogSnapshot);
  const [error, setError] = useState<string | null>(null);

  const [pendingSelection, setPendingSelection] =
    useState<ThemeSelection | null>(null);

  const [failedSelection, setFailedSelection] = useState<ThemeSelection | null>(
    null,
  );

  const [selectionSlow, setSelectionSlow] = useState(false);
  const catalogRequests = useRef(new LatestRequest());
  const selectionPending = useRef(false);
  const catalogLoadPending = useRef(false);
  const catalogLoadQueued = useRef(false);

  const requestedView = useMemo<View>(() => {
    const first = subPath.split("/").filter(Boolean)[0] ?? "";

    return (VIEWS as readonly string[]).includes(first)
      ? (first as View)
      : "thread";
  }, [subPath]);

  const loadRef = useRef<() => void>(() => {});
  useEffect(() => {
    let cancelled = false;

    const load = () => {
      if (selectionPending.current || catalogLoadPending.current) {
        catalogLoadQueued.current = true;

        return;
      }

      catalogLoadQueued.current = false;
      catalogLoadPending.current = true;
      const request = catalogRequests.current.begin();
      withRpcTimeout(rpc.call("themeCatalog", {}), "Theme catalog")
        .then((c) => {
          if (
            !cancelled &&
            !catalogLoadQueued.current &&
            catalogRequests.current.isLatest(request)
          ) {
            commitCatalog(c, setCatalog);
            setError(null);
          }
        })
        .catch((e) => {
          if (
            !cancelled &&
            !catalogLoadQueued.current &&
            catalogRequests.current.isLatest(request)
          ) {
            setError(String(e));
          }
        })
        .finally(() => {
          catalogLoadPending.current = false;

          if (!cancelled && catalogLoadQueued.current) load();
        });
    };

    loadRef.current = load;
    load();

    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, 8000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [rpc]);
  useRealtime("theme-preview:changed", () => loadRef.current());

  useEffect(() => {
    if (!pendingSelection) {
      setSelectionSlow(false);

      return;
    }

    const timer = setTimeout(() => setSelectionSlow(true), 5_000);

    return () => clearTimeout(timer);
  }, [pendingSelection]);

  useLayoutEffect(() => {
    const header = headerRef.current;

    if (!header) return;
    const measure = () => setHeaderHeight(header.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(header);

    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = rootRef.current;

    if (!el) return;

    const measure = () => {
      const width = el.clientWidth;
      const band = layoutBandForWidth(width);
      setLayout((current) =>
        current.band === band && current.width === width
          ? current
          : { band, width },
      );
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);

    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const applySelection = (selection: ThemeSelection) => {
    if (selectionPending.current) return;
    setMode(selection.mode);
    selectionPending.current = true;
    setPendingSelection(selection);
    setFailedSelection(null);
    setError(null);
    const request = catalogRequests.current.begin();
    withRpcTimeout(
      rpc.call("setTheme", { themeId: selection.themeId }),
      "Theme selection",
    )
      .then((next) => {
        if (catalogRequests.current.isLatest(request)) {
          commitCatalog(next, setCatalog);
          setFailedSelection(null);
        }
      })
      .catch(() => {
        if (catalogRequests.current.isLatest(request))
          setFailedSelection(selection);
      })
      .finally(() => {
        if (catalogRequests.current.isLatest(request)) {
          selectionPending.current = false;
          setPendingSelection(null);

          if (catalogLoadQueued.current) loadRef.current();
        }
      });
  };

  const pick = (themeId: string, nextMode: Mode) =>
    applySelection({ themeId, mode: nextMode });

  const retrySelection = () => {
    if (failedSelection) applySelection(failedSelection);
  };

  const revision = `${mode}:${catalog.activeThemeId ?? ""}:${catalog.revision}`;
  const computed = useComputedTokens(ALL_TOKENS, revision);
  const radii = useResolvedRadii(revision);
  const mobile = layout.band === "mobile";
  const railWidth = SURFACE_RAIL_WIDTH;
  const showRail = layout.band === "desktop";
  const contentInset = contentInsetForWidth(layout.width);

  const frameWidth =
    Math.min(layout.width, STUDIO_MAX_WIDTH) -
    (showRail ? railWidth : 0) -
    contentInset * 2;

  const mobilePreview = frameWidth < 768;

  const view =
    mobilePreview && requestedView === "split" ? "thread" : requestedView;

  const displayThemeId = pendingSelection?.themeId ?? catalog.activeThemeId;

  const displayThemeName =
    catalog.themes.find((theme) => theme.id === displayThemeId)?.name ??
    "Current theme";

  return (
    <div
      ref={rootRef}
      data-tp-root
      data-tp-band={layout.band}
      style={{
        height: "100%",
        overflowY: "auto",
        overflowX: "hidden",
        background: v("canvas", v("background")),
        color: v("foreground"),
        fontFamily: SANS,
        letterSpacing: v("tracking-normal", "0em"),
      }}
    >
      <div
        ref={headerRef}
        style={{
          position: "sticky",
          top: 0,
          zIndex: 20,
          borderBottom: `1px solid ${v("border-seam", v("border"))}`,
          background: v("canvas", v("background")),
        }}
      >
        <div
          data-tp-header-inner=""
          style={{
            width: "100%",
            maxWidth: STUDIO_MAX_WIDTH,
            margin: "0 auto",
            boxSizing: "border-box",
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            rowGap: space(2),
            gap: space(2),
            padding: `${space(3)} ${contentInset}px`,
          }}
        >
          <Tabs
            className={cn("min-w-0 flex-1", mobile && "basis-full")}
            value={view}
            onValueChange={(next) =>
              navigate.toPluginPanel("preview", { subPath: next })
            }
          >
            <TabsList
              data-tp-view-control=""
              aria-label="Preview view"
              className={cn(mobile && "grid w-full grid-cols-3")}
            >
              {VIEWS.filter((item) => !mobilePreview || item !== "split").map(
                (item) => (
                  <TabsTrigger
                    key={item}
                    value={item}
                    className={cn(
                      "min-w-0 cursor-pointer",
                      mobile && "text-xs",
                    )}
                  >
                    {VIEW_LABEL[item]}
                  </TabsTrigger>
                ),
              )}
            </TabsList>
          </Tabs>
          {error ? (
            <span
              style={{
                fontSize: 12,
                color: v("destructive-text", v("destructive")),
              }}
            >
              {error}
            </span>
          ) : null}
          <div
            style={{
              flex: mobile ? "1 1 100%" : "0 1 auto",
              minWidth: 0,
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "flex-end",
              gap: space(1),
            }}
          >
            <ThemePicker
              catalog={catalog}
              computed={computed}
              mode={mode}
              pendingSelection={pendingSelection}
              selectionSlow={selectionSlow}
              selectionFailed={failedSelection !== null}
              onPick={pick}
              onRetry={retrySelection}
            />
          </div>
        </div>
      </div>

      <div
        style={{ borderBottom: `1px solid ${v("border-seam", v("border"))}` }}
      >
        <div
          data-tp-layout={layout.band}
          style={{
            width: "100%",
            maxWidth: STUDIO_MAX_WIDTH,
            margin: "0 auto",
            minHeight: 0,
            display: "grid",
            gridTemplateColumns: showRail
              ? `minmax(0, 1fr) ${railWidth}px`
              : "minmax(0, 1fr)",
            alignItems: "start",
          }}
        >
          <div data-tp-area="mock" style={{ minWidth: 0 }}>
            <div
              data-tp-mock-container=""
              style={{
                width: "100%",
                maxWidth: "100%",
                minWidth: 0,
                boxSizing: "border-box",
                padding: contentInset,
              }}
            >
              <Frame
                view={view}
                themeName={displayThemeName}
                mode={mode}
                mobile={mobilePreview}
              />
            </div>
          </div>
          {showRail ? (
            <div
              data-tp-section="rail"
              style={{
                minWidth: 0,
                alignSelf: "stretch",
                padding: `${contentInset}px ${contentInset}px ${space(4)}`,
                borderLeft: `1px solid ${v("border-seam", v("border"))}`,
                background: v("surface-recessed-soft-solid", v("card")),
              }}
            >
              <StageRail />
            </div>
          ) : null}
        </div>
      </div>

      {(!showRail
        ? (["overlays", "components", "stylesheet"] as const)
        : (["stylesheet"] as const)
      ).map((area) => (
        <PreviewSection
          key={area}
          area={area}
          collapsedByDefault={mobile}
          style={{
            width: "100%",
            maxWidth: STUDIO_MAX_WIDTH,
            margin: "0 auto",
            boxSizing: "border-box",
            scrollMarginTop: headerHeight + 12,
            padding: `${space(2)} ${contentInset}px`,
            borderBottom: `1px solid ${v("border-seam", v("border"))}`,
          }}
        >
          {area === "overlays" ? (
            <OverlaySpecimens />
          ) : area === "components" ? (
            <ComponentsSection stacked={mobile} />
          ) : (
            <StyleSheetSection computed={computed} radii={radii} />
          )}
        </PreviewSection>
      ))}
      <div style={{ height: space(8) }} />
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "preview",
    title: "Theme Preview",
    icon: "Palette",
    path: "preview",
    component: PreviewPage,
  });
});
