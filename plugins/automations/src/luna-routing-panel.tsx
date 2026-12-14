import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type {
  RouteScope,
  RouteState,
  RouteView,
  RoutingAuthority,
  RoutingChange,
  RoutingCommand,
  RoutingLevel,
  routingContract,
} from "./luna-routing-contract.js";

const control =
  "min-h-7 h-auto max-sm:min-h-11 pointer-coarse:min-h-11 whitespace-normal max-w-full";

const field =
  control +
  " border border-border rounded-md bg-background px-2 focus-visible:outline-2 focus-visible:outline-foreground";

const levels: Record<RoutingLevel, string> = {
  observe: "Observe · Show evidence only",
  advise: "Advise · Suggest private next steps",
  coordinate: "Coordinate · Ask one approved specialist",
  act: "Act · Run one approved rule",
};

const progress: Record<RouteState, string> = {
  reserving: "Checking ownership and usage",
  reserved: "One start reserved",
  submitting: "Waiting for a receipt",
  running: "Work is in progress",
  unknown: "The outcome is unknown. Check the original worker before retrying.",
  stopping: "Waiting for stop confirmation. Reassignment is on hold.",
  stopped: "Stop confirmed",
  revoked: "Access changed. Review sources.",
  returning: "Waiting for private delivery",
  delivered: "Result returned to the original request",
  failed: "The worker failed. Inspect the original request.",
  timeout: "The deadline passed. Check the original request.",
  takeover: "A person took over the request",
  declined: "The specialist declined. Review the original request.",
  denied: "No work started. Check ownership.",
};

type Call = (command: RoutingCommand) => Promise<RouteView>;

function RuleDetails({
  rule,
}: {
  rule: NonNullable<RoutingAuthority["rule"]>;
}) {
  return (
    <p>
      {rule.id} · Revision {rule.revision} · {rule.actionId} · Action revision{" "}
      {rule.actionRevision} · {rule.ceiling}
    </p>
  );
}

function Limits({ value }: { value: RoutingAuthority }) {
  return (
    <>
      <p>
        {value.responsibility} · {value.slot}
      </p>
      <p>Sources · {value.sources.join(", ")}</p>
      <p>
        Recipients ·{" "}
        {value.recipients
          .map((peer) => peer.name + " on " + peer.hostId + " · " + peer.model)
          .join(", ") || "None"}
      </p>
      <p>
        Preference ·{" "}
        {value.recipients.find((item) => item.id === value.preferred)?.name ??
          "Ask on ties"}
      </p>
      {value.level === "act" && value.rule && <RuleDetails rule={value.rule} />}
      <p>
        One read-only start · Up to {value.maxMinutes} min · No forwarding,
        edits or shared replies
      </p>
      <p>
        Return privately to {value.destination}. Stop on expiry or loss of
        access.
      </p>
    </>
  );
}

type Pane =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "ready"; view: RouteView };

export function LunaRoutingView({ call }: { call: Call }) {
  const [pane, setPane] = useState<Pane>({ kind: "loading" });
  const [draft, setDraft] = useState<RoutingChange | null>(null);
  const [message, setMessage] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const [minimized, setMinimized] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const opener = useRef("");
  const surface = useRef<HTMLElement>(null);
  const restore = useRef(false);
  const serial = useRef({ revision: 0 });

  const run = useCallback(
    async (command: RoutingCommand, announcement = "") => {
      const ticket = ++serial.current.revision;
      setPane({ kind: "loading" });
      setMessage("");

      try {
        const view = await call(command);

        if (ticket !== serial.current.revision) return;

        if (view.expiresAt <= Date.now()) throw new Error("Expired review.");

        setPane({ kind: "ready", view });
        setMessage(announcement);

        if (command.kind === "save") setDraft(null);
      } catch {
        if (ticket === serial.current.revision)
          setPane({ kind: "unavailable" });
      }
    },
    [call],
  );

  useEffect(() => {
    const request = serial.current;

    void run({ kind: "open" });

    return () => {
      request.revision++;
    };
  }, [run]);

  useLayoutEffect(() => {
    if (pane.kind !== "ready") return;
    const { view } = pane;

    if (restore.current) {
      restore.current = false;

      const previous =
        Array.from(surface.current?.querySelectorAll("button") ?? []).find(
          (button) =>
            button.textContent === opener.current &&
            !button.closest("details:not([open])"),
        ) ?? title.current;

      previous?.focus();
    } else if (
      view.result.kind === "authority" ||
      (view.result.kind === "preview" && !minimized)
    )
      title.current?.focus();

    const timer = setTimeout(
      () => setPane({ kind: "unavailable" }),
      Math.max(0, view.expiresAt - Date.now()),
    );

    return () => clearTimeout(timer);
  }, [pane, minimized]);

  if (pane.kind === "loading") return <p>Checking access…</p>;

  if (pane.kind === "unavailable")
    return (
      <div>
        <p role="status">
          Check the current receipt and access before trying again.
        </p>
        <Button
          variant="outline"
          className={control}
          onClick={() => void run({ kind: "open" })}
        >
          Refresh status
        </Button>
      </div>
    );

  const { view } = pane;
  const { authority, result } = view;

  const selection = draft ?? {
    level: authority.level,
    preferred: authority.preferred,
  };

  function cancel() {
    restore.current = true;
    setMinimized(result.kind === "preview");
    void run({ kind: "open" });
  }

  function action(
    label: string,
    command: RoutingCommand,
    main = false,
    announcement = "",
  ) {
    return (
      <Button
        className={control}
        variant={main ? "default" : "outline"}
        onClick={(event) => {
          opener.current = event.currentTarget.textContent ?? "";
          setMinimized(false);
          void run(command, announcement);
        }}
      >
        {label}
      </Button>
    );
  }

  function content() {
    switch (result.kind) {
      case "follow":
        return (
          <>
            <p>
              {result.actor} owns this work. Luna will follow the original
              result. No new start.
            </p>
            <a className="underline" href={result.path}>
              Inspect {result.actor}
            </a>
          </>
        );
      case "hold":
        return <p>{result.reason}</p>;
      case "resolved":
        return <p>The source reports this blocker resolved.</p>;
      case "observe":
        return <p>Status only. No work started.</p>;
      case "advise":
        return <p>{result.suggestion}</p>;
      case "choose":
        return (
          <>
            <p>
              Choose one specialist for this request. Your preference stays
              unchanged.
            </p>
            {result.recipients.map((peer) => (
              <div key={peer.id}>
                {action("Review " + peer.name, {
                  kind: "select",
                  target: peer.id,
                })}{" "}
                · {peer.hostId} · {peer.model}
              </div>
            ))}
          </>
        );
      case "authority":
        return (
          <>
            <p>Current · {levels[authority.level]}</p>
            <p>Proposed · {levels[result.proposed.level]}</p>
            <Limits value={result.proposed} />
            <p>Saving this change starts no work.</p>
            {action(
              "Save authority",
              {
                kind: "save",
                change: {
                  level: result.proposed.level,
                  preferred: result.proposed.preferred,
                },
                review: result.review,
              },
              true,
              "Authority saved. No work started.",
            )}
          </>
        );
      case "preview":
        return minimized ? (
          <Button
            variant="outline"
            className={control}
            onClick={() => setMinimized(false)}
          >
            Review {result.target.name}
          </Button>
        ) : (
          <>
            <p>
              {result.target.name} · {result.target.hostId} ·{" "}
              {result.target.model}
            </p>
            <p>{result.why}</p>
            {result.rule && <RuleDetails rule={result.rule} />}
            <p>Exact excerpt</p>
            <blockquote className="whitespace-pre-wrap border-l-2 border-border pl-2">
              {result.excerpt}
            </blockquote>
            <p>
              Other projects, room history and unselected messages stay private.
            </p>
            <p>
              One read-only start of {result.remaining} available · No
              forwarding · Due {new Date(result.deadline).toLocaleString()}
            </p>
            <p>
              Return privately to {authority.destination}. Stop on expiry or
              loss of access.
            </p>
            {result.skipped.length > 0 && (
              <details>
                <summary>Other specialists</summary>
                {result.skipped.map((item) => (
                  <p key={item}>{item}</p>
                ))}
              </details>
            )}
            {action(
              result.rule
                ? "Run " + result.rule.id + " once"
                : "Ask " + result.target.name + " once",
              {
                kind: "confirm",
                target: result.target.id,
                review: result.review,
              },
              true,
            )}
          </>
        );
      case "progress":
        return (
          <>
            <p>{result.recipient}</p>
            <p>
              {result.charged === null
                ? "Usage unconfirmed"
                : result.charged + " starts charged"}{" "}
              · Due {new Date(result.deadline).toLocaleString()} · Private
              return to {authority.destination}
            </p>
            {result.state === "delivered" && result.privateAnswer && (
              <p className="whitespace-pre-wrap">{result.privateAnswer}</p>
            )}
            {result.next && (
              <a className="underline" href={result.next}>
                Inspect worker
              </a>
            )}
            {result.canStop &&
              action("Request stop for " + result.recipient, {
                kind: "stop",
                operation: result.operation,
              })}
            {action("Refresh status", { kind: "open" })}
          </>
        );
    }
  }

  const reviewing =
    result.kind === "authority" || (result.kind === "preview" && !minimized);

  return (
    <section
      ref={surface}
      className="min-w-0 space-y-2 text-sm text-foreground [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          !reviewing ||
          event.target instanceof HTMLSelectElement
        )
          return;

        event.stopPropagation();

        const disclosure =
          event.target instanceof Element
            ? event.target.closest("details[open]")
            : null;

        if (disclosure instanceof HTMLDetailsElement) {
          disclosure.open = false;
          disclosure.querySelector("summary")?.focus();

          return;
        }

        cancel();
      }}
    >
      <h3 ref={title} tabIndex={-1} className="font-semibold">
        {view.project} · {levels[authority.level]}
      </h3>
      {view.question && (
        <a className="block underline" href={view.question}>
          Open existing decision
        </a>
      )}
      {result.kind === "progress" && (
        <p role="status">{progress[result.state]}</p>
      )}
      {content()}
      {reviewing && (
        <Button className={control} variant="outline" onClick={cancel}>
          Cancel
        </Button>
      )}
      <ul>
        {view.evidence.map((item) => (
          <li key={item.path + item.label}>
            <a className="underline" href={item.path}>
              {item.label}
            </a>
          </li>
        ))}
      </ul>
      {view.canEdit && result.kind !== "authority" && (
        <details
          open={expanded}
          onToggle={(event) => setExpanded(event.currentTarget.open)}
        >
          <summary className={control}>Luna’s authority</summary>
          <Limits value={authority} />
          <label className="flex flex-col">
            Preview authority
            <select
              className={field}
              value={selection.level}
              onChange={(event) => {
                const level = event.target.value as RoutingLevel;

                setDraft({ ...selection, level });
              }}
            >
              {Object.entries(levels).map(([level, name]) => (
                <option key={level} value={level}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col">
            Saved routing preference
            <select
              className={field}
              value={selection.preferred ?? ""}
              onChange={(event) =>
                setDraft({
                  ...selection,
                  preferred: event.target.value || null,
                })
              }
            >
              <option value="">Ask on ties</option>
              {authority.recipients.map((peer) => (
                <option key={peer.id} value={peer.id}>
                  {peer.name}
                </option>
              ))}
            </select>
          </label>
          {action("Review authority", { kind: "authority", change: selection })}
        </details>
      )}
      {result.kind !== "progress" && <p role="status">{message}</p>}
    </section>
  );
}

function ConnectedRoutingPanel({ scope }: { scope: RouteScope }) {
  const rpc = useRpc<typeof routingContract>();
  const connection = useRealtimeConnectionState();
  const [revision, setRevision] = useState(0);
  const invalidate = useCallback(() => setRevision((n) => n + 1), []);

  useRealtime("luna-changed", invalidate);

  const { projectId, reference } = scope ?? {};

  const call = useCallback<Call>(
    async (command) => {
      if (!projectId || !reference)
        throw new Error("Choose an authorized source.");

      return rpc.call("luna_route", {
        scope: { projectId, reference },
        command,
      });
    },
    [rpc, projectId, reference],
  );

  if (connection !== "connected")
    return <p role="status">Reconnect to verify current access.</p>;

  return (
    <LunaRoutingView
      key={JSON.stringify([projectId, reference, revision])}
      call={call}
    />
  );
}

export function LunaRoutingPanel({ scope }: { scope: RouteScope | null }) {
  return scope ? (
    <ConnectedRoutingPanel scope={scope} />
  ) : (
    <p>Sample only. Enable Luna to review a project.</p>
  );
}
