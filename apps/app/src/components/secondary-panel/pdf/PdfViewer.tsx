import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { PdfFilePreview } from "@omnyo/client-core";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { sameOriginWorkerUrl } from "@/lib/same-origin-worker-url";
import { appSurfaceRequestInit } from "@/lib/app-surface";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import workerUrl from "./pdf.worker.ts?worker&url";
import type { Match, Page, PdfRequest, PdfResponse } from "./pdf-protocol";
import { PdfPage } from "./PdfPage";

/** A collapsed panel can stay mounted with cached query data. */
export const PdfViewerActiveContext = createContext(true);

function Tool({
  label,
  icon,
  click,
  disabled = false,
}: {
  label: string;
  icon: IconName;
  click: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      onClick={click}
      disabled={disabled}
    >
      <Icon name={icon} aria-hidden />
    </Button>
  );
}

const steps = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];

export function PdfViewer({
  file,
  onRefresh,
}: {
  file: PdfFilePreview;
  onRefresh?: () => void;
}) {
  const active = useContext(PdfViewerActiveContext);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");

  const [session, setSession] = useState<{
    worker: Worker;
    pages: number;
  } | null>(null);

  const [page, setPage] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [info, setInfo] = useState<Page | null>(null);
  const [selection, setSelection] = useState<Match | null>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const [index, setIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const [limited, setLimited] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const searchId = useRef(0);

  useEffect(() => {
    setError("");
    setInfo(null);
    setSession(null);
    setSelection(null);

    if (!active) return;
    let worker: Worker;

    try {
      worker = new Worker(sameOriginWorkerUrl(workerUrl), {
        type: "module",
        name: "PDF preview",
      });
    } catch {
      setError("PDF rendering is unavailable in this browser.");

      return;
    }

    function fail(message: string) {
      dispose();
      setInfo(null);
      setSelection(null);
      setSession(null);
      setError(message);
    }

    let disposed = false;

    function dispose() {
      if (disposed) return;
      disposed = true;
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }

    worker.onerror = () => fail("Couldn’t load the PDF viewer.");
    worker.onmessageerror = () =>
      fail("Couldn’t read the PDF worker response.");
    worker.onmessage = ({ data }: MessageEvent<PdfResponse>) => {
      if (data.type === "ready") {
        setPage((n) => Math.min(data.pages, n));
        setSession({ worker, pages: data.pages });
      }

      if (data.type === "error") fail(data.message);

      if (data.type === "page") setInfo(data.info);

      if (data.type === "matches" && data.id === searchId.current) {
        setMatches((previous) => previous.concat(data.matches));
        setLimited(data.limited);
        setSearching(!data.done);
      }
    };

    try {
      worker.postMessage({
        type: "open",
        source: {
          bytes: file.bytes,
          sizeBytes: file.sizeBytes,
          etag: file.etag,
          url: new URL(file.url, window.location.href).href,
          headers: [...new Headers(appSurfaceRequestInit().headers)],
        },
      } satisfies PdfRequest);
    } catch {
      fail("Couldn’t start the PDF viewer.");
    }

    return dispose;
  }, [active, file.bytes, file.sizeBytes, file.url, file.etag, attempt]);

  useEffect(() => {
    session?.worker.postMessage({
      type: "page",
      page,
      rotation,
    } satisfies PdfRequest);
  }, [session, page, rotation]);

  useEffect(() => {
    const id = ++searchId.current;
    setMatches([]);
    setIndex(0);
    setLimited(false);
    setSearching(Boolean(query.trim()));

    if (!session) return;

    const run = (text: string) =>
      session.worker.postMessage({
        type: "search",
        query: text,
        id,
      } satisfies PdfRequest);

    run("");

    if (!query.trim()) return;
    const timer = setTimeout(() => run(query.trim()), 160);

    return () => clearTimeout(timer);
  }, [query, session]);

  const current = matches[index];
  useEffect(() => {
    if (current) setPage(current.page);
  }, [current]);

  if (!active) return null;
  const pages = session?.pages ?? 0;

  const visible =
    info?.page === page && info.rotation === rotation ? info : null;

  const selected = selection?.page === page ? selection : null;

  const copied =
    selected && visible
      ? visible.glyphs
          .slice(selected.start, selected.end)
          .map((g) => g.text)
          .join("")
          .replaceAll("\r\n", "\n")
      : "";

  function step(delta: number) {
    if (!matches.length) return;
    const next = (index + matches.length + delta) % matches.length;
    setIndex(next);
    setPage(matches[next]!.page);
  }

  function changeZoom(direction: number) {
    if (!visible) return;
    const paper = root.current?.querySelector("[data-pdf-sheet]");
    const ratio = zoom || (paper?.clientWidth ?? visible.width) / visible.width;

    const next =
      direction > 0
        ? steps.find((z) => z > ratio + 0.001)
        : [...steps].reverse().find((z) => z < ratio - 0.001);

    if (next !== undefined) setZoom(next);
  }

  return (
    <div
      ref={root}
      role="region"
      aria-label="PDF viewer"
      tabIndex={0}
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      onPointerDown={(e) => {
        if ((e.target as Element).closest("[data-pdf-sheet]"))
          root.current?.focus({ preventScroll: true });
      }}
      onCopy={(e) => {
        if (copied && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          e.clipboardData.setData("text/plain", copied);
        }
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
          input.current?.select();

          return;
        }

        if (e.target instanceof HTMLInputElement || !pages) return;

        if (e.key === "Escape") setSelection(null);
        else if (e.key === "PageDown" || e.key === "ArrowRight")
          setPage(Math.min(page + 1, pages));
        else if (e.key === "PageUp" || e.key === "ArrowLeft")
          setPage(Math.max(page - 1, 1));
        else if (e.key === "Home") setPage(1);
        else if (e.key === "End") setPage(pages);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1 text-xs tabular-nums">
        <Tool
          label="Previous page"
          icon="ChevronLeft"
          click={() => setPage(page - 1)}
          disabled={page <= 1 || !session}
        />
        <input
          key={page}
          className="h-7 w-11 rounded-md border border-border bg-background text-center"
          aria-label="Page number"
          inputMode="numeric"
          disabled={!pages}
          defaultValue={page}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const n = Number(e.currentTarget.value);

            if (Number.isInteger(n) && n >= 1 && n <= pages) setPage(n);
            else e.currentTarget.value = String(page);
          }}
        />
        <span className="text-muted-foreground">/ {pages || "…"}</span>
        <Tool
          label="Next page"
          icon="ChevronRight"
          click={() => setPage(page + 1)}
          disabled={page >= pages}
        />
        <Tool
          label="Zoom out"
          icon="ZoomOut"
          click={() => changeZoom(-1)}
          disabled={!visible || zoom === 0.25}
        />
        <Button
          variant="ghost"
          size="sm"
          aria-label="Fit page"
          onClick={() => setZoom(0)}
        >
          {zoom ? Math.round(zoom * 100) + "%" : "Fit"}
        </Button>
        <Tool
          label="Zoom in"
          icon="ZoomIn"
          click={() => changeZoom(1)}
          disabled={!visible || zoom === 8}
        />
        <Tool
          label="Rotate left"
          icon="RotateCcw"
          click={() => setRotation((rotation + 3) % 4)}
          disabled={!visible}
        />
        {copied && (
          <Tool
            label="Copy selection"
            icon="Copy"
            click={() => void copyToClipboardWithToast(copied)}
          />
        )}
        <div className="ml-auto flex min-w-0 items-center gap-1">
          <input
            ref={input}
            type="search"
            aria-label="Find in PDF"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            disabled={!pages}
            placeholder="Find in PDF"
            className="h-7 w-28 min-w-0 rounded-md border border-border bg-background px-2"
            maxLength={256}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                step(e.shiftKey ? -1 : 1);
                e.preventDefault();
              }

              if (e.key === "Escape") {
                setQuery("");
                root.current?.focus();
                e.stopPropagation();
              }
            }}
          />
          {query.trim() && (
            <>
              <span role="status" className="whitespace-nowrap">
                {matches.length ? index + 1 : 0}/{matches.length}
                {limited ? "+" : searching ? "…" : ""}
              </span>
              <Tool
                label="Previous match"
                icon="ChevronUp"
                click={() => step(-1)}
                disabled={!matches.length}
              />
              <Tool
                label="Next match"
                icon="ChevronDown"
                click={() => step(1)}
                disabled={!matches.length}
              />
            </>
          )}
          <Button asChild size="icon-sm" variant="ghost">
            <a
              aria-label="Download"
              download={file.name ?? file.path.split("/").at(-1)}
              href={file.url}
            >
              <Icon name="Download" aria-hidden />
            </a>
          </Button>
        </div>
      </div>
      {error ? (
        <div
          className="m-auto flex flex-col items-center gap-2 p-4 text-sm"
          role="alert"
        >
          {error}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (onRefresh) onRefresh();
              else setAttempt((i) => i + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : session && visible ? (
        <PdfPage
          key={page + "-" + rotation}
          worker={session.worker}
          info={visible}
          zoom={zoom}
          selection={selected}
          onSelect={setSelection}
          matches={matches.filter((m) => m.page === page)}
          current={current?.page === page ? current : undefined}
        />
      ) : (
        <span className="m-auto text-sm text-muted-foreground" role="status">
          Loading PDF…
        </span>
      )}
    </div>
  );
}
