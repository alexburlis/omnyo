import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  PUBLIC_MAC_DOWNLOAD_PATH,
  parsePublicMacDownloadPayload,
  type PublicMacDownload,
} from "./site";

const REVALIDATE_INTERVAL_MS = 30_000;

const PublicMacDownloadContext = createContext<
  PublicMacDownload | null | undefined
>(undefined);

function sameDownload(
  left: PublicMacDownload | null | undefined,
  right: PublicMacDownload | null | undefined,
): boolean {
  return left?.version === right?.version && left?.url === right?.url;
}

export async function fetchLatestPublicMacDownload(
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<PublicMacDownload | null> {
  try {
    const response = await fetchImpl(PUBLIC_MAC_DOWNLOAD_PATH, {
      cache: "no-store",
      credentials: "omit",
      headers: { accept: "application/json" },
      signal,
    });

    if (!response.ok) return null;

    return parsePublicMacDownloadPayload(await response.json());
  } catch {
    return null;
  }
}

const defaultFetcher = (signal?: AbortSignal) =>
  fetchLatestPublicMacDownload(globalThis.fetch, signal);

export function PublicMacDownloadProvider({
  initial,
  children,
  fetcher = defaultFetcher,
}: {
  initial: PublicMacDownload | null;
  children: ReactNode;
  fetcher?: (signal?: AbortSignal) => Promise<PublicMacDownload | null>;
}) {
  const [download, setDownload] = useState<PublicMacDownload | null>(initial);
  const hasLiveValueRef = useRef(false);
  const lastCheckRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (hasLiveValueRef.current || initial === null) return;

    setDownload((previous) =>
      sameDownload(previous, initial) ? previous : initial,
    );
  }, [initial]);

  useEffect(() => {
    const refresh = () => {
      lastCheckRef.current = Date.now();
      controllerRef.current?.abort();

      const controller = new AbortController();
      controllerRef.current = controller;

      void fetcher(controller.signal).then((next) => {
        if (controller.signal.aborted || next === null) return;

        hasLiveValueRef.current = true;
        setDownload((previous) =>
          sameDownload(previous, next) ? previous : next,
        );
      });
    };

    refresh();

    const onVisibility = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastCheckRef.current >= REVALIDATE_INTERVAL_MS
      ) {
        refresh();
      }
    };

    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [fetcher]);

  return (
    <PublicMacDownloadContext.Provider value={download}>
      {children}
    </PublicMacDownloadContext.Provider>
  );
}

export function usePublicMacDownload(
  explicit?: PublicMacDownload | null,
): PublicMacDownload | null {
  const provided = useContext(PublicMacDownloadContext);

  return provided !== undefined
    ? (provided ?? explicit ?? null)
    : (explicit ?? null);
}
