import { useEffect, useRef, useState } from "react";
import { useStore } from "jotai";
import type {
  ContentSearchOptions,
  ContentSearchOperation,
  ContentSearchPage,
  ContentSearchResult,
} from "@omnyo/host-daemon-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import { sdk } from "@/lib/sdk";
import { NewTabActions } from "./NewTabActions";
import type { NewTabFileSearchProps } from "./NewTabFileSearch";

interface ReturnPosition {
  scope: string;
  options: ContentSearchOptions;
  index: number;
  searchId: string;
  cancel: () => void;
}

const bookmarks = new WeakMap<ReturnType<typeof useStore>, ReturnPosition>();

const empty: ContentSearchOptions = {
  kind: "start",
  query: "",
  folder: "",
  matchCase: false,
  include: "",
  exclude: "",
};

type Phase =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "page"; page: ContentSearchPage; loading: boolean }
  | { kind: "cancelled"; received?: number }
  | Exclude<ContentSearchResult, { kind: "page" | "match" | "cancelled" }>;

const partial = {
  entries: "10,000 entries",
  bytes: "32 MiB scanned",
  matches: "500 matches",
  time: "5 seconds elapsed",
  skipped: "files skipped",
};

function summarize(state: Phase) {
  switch (state.kind) {
    case "idle":
      return "Type a word or phrase to search.";
    case "pending":
      return "Searching…";
    case "expired":
      return "Search expired or workspace changed. Refresh the search.";
    case "unsupported":
      return "The selected machine needs an update to search contents.";
    case "changed":
      return "File changed. Refresh before opening this match.";
    case "busy":
      return "Search workers are busy. Try again shortly.";
    case "timeout":
      return "Partial · 5 seconds elapsed before results arrived. Narrow the search.";
    case "cancelled":
      return (
        "Cancelled · " +
        (state.received ?? 0) +
        " shown. Final count unavailable."
      );
    case "failed":
      return "Search unavailable. Check the machine and search options, then retry.";
    case "page": {
      const { page } = state;
      const n = page.total;

      const count =
        n +
        " " +
        (n === 1 ? "match" : "matches") +
        " in " +
        page.scanned +
        (page.scanned === 1 ? " file searched" : " files searched");

      if (page.reason === "complete")
        return (
          "Complete · " +
          (n === 0
            ? "No matches in " + page.scanned + " files searched"
            : count)
        );

      return (
        "Partial · " +
        count +
        " · " +
        partial[page.reason] +
        ". Narrow the search."
      );
    }
  }
}

function searchScope(props: NewTabFileSearchProps) {
  return JSON.stringify([
    props.currentThreadId,
    props.projectId,
    props.environmentId,
    props.hostId,
  ]);
}

export function SearchModes({
  fileNames,
  ...props
}: NewTabFileSearchProps & { fileNames: React.ReactNode }) {
  const client = useStore();
  const scope = searchScope(props);

  const [bookmark, setBookmark] = useState(() => {
    const saved = bookmarks.get(client);

    return saved?.scope === scope && !props.initialQuery ? saved : undefined;
  });

  const [contents, setContents] = useState(Boolean(bookmark));
  useEffect(() => {
    const previous = bookmarks.get(client);

    if (!previous) return;
    bookmarks.delete(client);

    if (previous !== bookmark) previous.cancel();
  }, [bookmark, client]);

  if (
    props.showFileSearch === false ||
    (!props.environmentId && !props.projectId)
  )
    return fileNames;

  return (
    <>
      <div
        role="group"
        aria-label="Search in"
        className="flex items-center gap-1"
      >
        {(["File names", "Contents"] as const).map((label, index) => (
          <Button
            key={label}
            type="button"
            className="min-h-7 pointer-coarse:min-h-11"
            size="sm"
            variant={contents === (index === 1) ? "secondary" : "ghost"}
            aria-pressed={contents === (index === 1)}
            onClick={() => {
              if (index === 0) {
                bookmarks.get(client)?.cancel();
                setBookmark(undefined);
              }

              setContents(index === 1);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      {contents ? <Contents {...props} bookmark={bookmark} /> : fileNames}
    </>
  );
}

function Contents(
  props: NewTabFileSearchProps & { bookmark?: ReturnPosition | undefined },
) {
  const { environmentId, projectId, hostId, onSelect, actions, bookmark } =
    props;

  const client = useStore();
  const [options, setOptions] = useState(bookmark?.options ?? empty);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<Phase>({ kind: "idle" });
  const [root, setRoot] = useState("");

  const active = useRef<{
    run: (op: ContentSearchOperation) => Promise<void>;
    stop: () => void;
  } | null>(null);

  const destination = useRef(bookmark?.index);
  const input = useRef<HTMLInputElement>(null);
  const resultFocus = useRef<HTMLButtonElement>(null);
  const scope = searchScope(props);
  const select = useRef(onSelect);
  useEffect(() => {
    select.current = onSelect;
  }, [onSelect]);

  const invalid = (["folder", "include", "exclude"] as const).find(
    (k) =>
      options[k] &&
      (/[\\:\u0000-\u001f]/u.test(options[k]) ||
        options[k]
          .split("/")
          .some((part) => !part || part === ".." || part === ".")),
  );

  useEffect(() => {
    if (!bookmark) input.current?.focus();
  }, [bookmark]);

  useEffect(() => {
    if (!options.query.length || invalid) {
      setState({ kind: "idle" });

      return;
    }

    const restore =
      bookmark?.options === options && revision === 0 ? bookmark : undefined;

    const id = restore?.searchId ?? crypto.randomUUID();
    const controller = new AbortController();

    const send = (operation: ContentSearchOperation) => {
      const args = {
        searchId: id,
        operation,
        ...(operation.kind === "cancel" ? {} : { signal: controller.signal }),
      };

      if (environmentId)
        return sdk.environments.contentSearch({ ...args, environmentId });

      if (!projectId) throw new Error("Missing project");

      return sdk.projects.contentSearch({
        ...args,
        projectId,
        ...(hostId ? { hostId } : {}),
      });
    };

    let sent = false;
    let running = false;

    const stop = () => {
      clearTimeout(timer);

      if (controller.signal.aborted) return;

      if (bookmarks.get(client)?.searchId === id) bookmarks.delete(client);
      controller.abort();

      if (sent)
        void send({ kind: "cancel" })
          .then(({ result }) => {
            if (active.current === job && result.kind === "failed")
              setState(result);
          })
          .catch(() => {
            if (active.current === job) setState({ kind: "failed" });
          });
    };

    const run = async (operation: ContentSearchOperation) => {
      if (running || controller.signal.aborted) return;
      running = true;
      sent = true;

      if (operation.kind !== "start")
        setState((old) =>
          old.kind === "page" ? { ...old, loading: true } : old,
        );

      try {
        const response = await send(operation);

        if (controller.signal.aborted) return;
        setRoot(response.root);
        const { result } = response;

        if (result.kind === "page") {
          setState((old) => ({
            kind: "page",
            loading: false,
            page:
              operation.kind === "page" && old.kind === "page"
                ? {
                    ...result,
                    matches: [...old.page.matches, ...result.matches],
                  }
                : result,
          }));
        } else if (result.kind === "match" && operation.kind === "open") {
          const { match } = result;

          const saved = {
            scope,
            options,
            index: operation.index,
            searchId: id,
            cancel: stop,
          };

          bookmarks.set(client, saved);
          setTimeout(() => {
            if (bookmarks.get(client) === saved) stop();
          }, 120000);
          setState((old) =>
            old.kind === "page" ? { ...old, loading: false } : old,
          );
          select.current({
            source: "workspace",
            path: match.path,
            position: {
              environmentId,
              hostId: response.hostId,
              line: match.line,
              column: match.column,
              length: match.length,
            },
          });
        } else if (result.kind !== "match") setState(result);
      } catch {
        if (!controller.signal.aborted) setState({ kind: "failed" });
      } finally {
        running = false;
      }
    };

    const job = { run, stop };
    active.current = job;
    setState({ kind: "pending" });

    const timer = setTimeout(
      () => void run(restore ? { kind: "page", offset: 0 } : options),
      restore ? 0 : 200,
    );

    return () => {
      active.current = null;

      if (bookmarks.get(client)?.searchId !== id) stop();
    };
  }, [
    options,
    invalid,
    environmentId,
    hostId,
    projectId,
    scope,
    client,
    bookmark,
    revision,
  ]);

  useEffect(() => {
    if (
      state.kind !== "page" ||
      state.loading ||
      destination.current === undefined
    )
      return;

    if (
      destination.current >= state.page.matches.length &&
      state.page.matches.length < state.page.total
    ) {
      void active.current?.run({
        kind: "page",
        offset: state.page.matches.length,
      });

      return;
    }

    destination.current = undefined;
    resultFocus.current?.focus();
  }, [state]);

  const edit = (patch: Partial<ContentSearchOptions>) => {
    active.current?.stop();
    destination.current = undefined;
    setOptions({ ...options, ...patch });
  };

  const cancel = () => {
    active.current?.stop();
    setState((current) => ({
      kind: "cancelled",
      received: current.kind === "page" ? current.page.matches.length : 0,
    }));
  };

  const running =
    state.kind === "pending" || (state.kind === "page" && state.loading);

  const resume = actions
    .filter((action) => action.id.startsWith("resume-terminal-"))
    .map((action) => ({
      ...action,
      onSelect: () => {
        cancel();
        action.onSelect();
      },
    }));

  return (
    <div className="flex min-w-0 flex-col gap-2 text-xs">
      <p className="break-all text-muted-foreground [overflow-wrap:anywhere]">
        Root · {root || environmentId || projectId}
        {hostId ? " · " + hostId : ""}
      </p>
      <Input
        ref={input}
        aria-label="Search file contents"
        data-panel-new-tab-item=""
        placeholder="Word or phrase"
        maxLength={240}
        value={options.query}
        onChange={(event) => edit({ query: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Escape" && running) {
            event.stopPropagation();
            cancel();
          }
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-1">
        <label className="flex min-h-7 items-center gap-2 pointer-coarse:min-h-11">
          <input
            type="checkbox"
            checked={options.matchCase}
            onChange={(event) => edit({ matchCase: event.target.checked })}
          />
          Match case
        </label>
        {running ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              cancel();
              input.current?.focus();
            }}
          >
            Stop
          </Button>
        ) : null}
        {!running && options.query && !invalid ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              active.current?.stop();
              setRevision((n) => n + 1);
            }}
          >
            Refresh search
          </Button>
        ) : null}
      </div>
      <details>
        <summary className="min-h-7 cursor-pointer pointer-coarse:min-h-11">
          Narrow search{" "}
          {options.folder || options.include || options.exclude
            ? "· Filters set"
            : ""}
        </summary>
        <div className="flex flex-col gap-2">
          {(["folder", "include", "exclude"] as const).map((key, i) => (
            <label key={key} className="capitalize">
              {key}
              <Input
                maxLength={512}
                value={options[key]}
                placeholder={["tests", "**/*.ts", "**/*.generated.ts"][i]}
                aria-invalid={invalid === key}
                onChange={(e) => edit({ [key]: e.target.value })}
              />
              {invalid === key ? (
                <span className="normal-case">
                  Use a relative path with forward slashes.
                </span>
              ) : null}
            </label>
          ))}
        </div>
      </details>
      <div role="status" aria-atomic="true" aria-busy={running}>
        {invalid ? "Check your filters." : summarize(state)}
      </div>
      {state.kind === "page" ? (
        <>
          {Object.values(state.page.skipped).some(Boolean) ? (
            <p className="text-muted-foreground">
              Skipped ·{" "}
              {Object.entries(state.page.skipped)
                .filter(([, n]) => n)
                .map(([k, n]) => n + " " + k)
                .join(", ")}
            </p>
          ) : null}
          {state.page.matches.map((hit, index) => (
            <button
              type="button"
              key={index}
              data-panel-new-tab-item=""
              ref={destination.current === index ? resultFocus : undefined}
              aria-disabled={state.loading}
              className="min-h-11 min-w-0 rounded-md px-2 py-1 text-left break-all [overflow-wrap:anywhere] hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-foreground"
              onClick={() => void active.current?.run({ kind: "open", index })}
            >
              <span className="block font-medium">
                {hit.path} · {hit.line}:{hit.column}
              </span>
              <code className="block max-w-full whitespace-pre-wrap [overflow-wrap:anywhere]">
                {hit.excerpt.slice(0, hit.matchOffset)}
                <mark>
                  {hit.excerpt.slice(
                    hit.matchOffset,
                    hit.matchOffset + hit.length,
                  )}
                </mark>
                {hit.excerpt.slice(hit.matchOffset + hit.length)}
              </code>
            </button>
          ))}
          {state.page.matches.length < state.page.total ? (
            <Button
              type="button"
              variant="outline"
              disabled={state.loading}
              onClick={() =>
                void active.current?.run({
                  kind: "page",
                  offset: state.page.matches.length,
                })
              }
            >
              Show more matches
            </Button>
          ) : null}
        </>
      ) : null}
      {resume.length ? <NewTabActions actions={resume} /> : null}
    </div>
  );
}
