import { useEffect, useId, useRef, useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { WebhookView, webhookContract } from "./bot-webhook-contract.js";
import {
  readWebhookDefinition,
  validateWebhookSample,
  webhookExample,
  webhookPath,
  webhookMaxBytes,
  webhookToleranceSeconds,
} from "./bot-webhook-model.js";

const hit =
  "min-h-7 h-auto max-w-full whitespace-normal py-1 pointer-coarse:min-h-11 [overflow-wrap:anywhere]";

const connection = {
  ready: "Ready",
  paused: "Paused. Resume in Access to accept events.",
  disconnected: "Disconnected. Connect in Access.",
  reauthorize: "Review access to reconnect.",
  verifying: "Verifying connection…",
  unavailable: "Unavailable. Check the connection in Access.",
};

const outcomes = {
  accepted: "Accepted for intake",
  rejected: "Rejected by schema",
  conflict: "Conflicting event ID",
};

type Draft = { scope: string; text: string };

export function WebhookSample({
  view,
  draft,
}: {
  view: WebhookView;
  draft?: React.RefObject<Draft | null>;
}) {
  const { definition, last, receiptCount } = view;
  const { action, eventType, version, fields, hookId } = definition;
  const example = webhookExample(definition);

  const [sample, edit] = useState(() =>
    draft?.current?.scope === view.scope ? draft.current.text : example,
  );

  function setSample(text: string) {
    if (draft) draft.current = { scope: view.scope, text };
    edit(text);
  }

  const [result, setResult] = useState<
    { ok: true } | { ok: false; error: string } | null
  >(null);

  const editor = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  function check() {
    const validation = validateWebhookSample(definition, sample);
    setResult(validation.ok ? { ok: true } : validation);

    if (!validation.ok) editor.current?.focus();
  }

  return (
    <section className="min-w-0 max-w-2xl space-y-3 text-sm [overflow-wrap:anywhere]">
      <h2 className="font-semibold">Incoming webhook · {hookId}</h2>
      <p>
        {view.projectId} · {view.actorId} sends events to{" "}
        {action.kind === "automation" ? "Automation" : "State Machine"}{" "}
        {action.id} (revision {action.revision}) as {view.principalId}.{" "}
        {action.kind === "automation"
          ? "Each accepted event can start the reviewed private automation. No reply."
          : "State Machine actions are unavailable. Choose a recurring private automation."}
      </p>
      <div className="space-y-1">
        <code className="whitespace-pre-wrap">
          POST {webhookPath}
          {hookId}
        </code>
        <p>
          {eventType} · v{version} · JSON up to {webhookMaxBytes / 1024} KiB
        </p>
        <p>
          Standard Webhooks v1 · Send webhook-id, webhook-timestamp in seconds
          and webhook-signature over the original bytes. Allow{" "}
          {webhookToleranceSeconds / 60} minutes either way.
        </p>
        <p>Connection · {connection[view.status]}</p>
        {view.signingVersion && <p>Signing version · {view.signingVersion}</p>}
        <p>
          Last live event ·{" "}
          {last
            ? outcomes[last.outcome] +
              " · " +
              new Date(last.at).toLocaleString()
            : "Unknown"}{" "}
          · Receipts {receiptCount}
        </p>
      </div>
      <div>
        <h3 className="font-medium">Required fields</h3>
        <ul>
          {fields.map(({ field, type, parameter }) => (
            <li key={field}>
              <code>{field}</code> ({type}) → {parameter}
            </li>
          ))}
        </ul>
      </div>
      <div className="space-y-2">
        <label htmlFor={id} className="font-medium">
          Local JSON sample
        </label>
        <Textarea
          id={id}
          ref={editor}
          spellCheck={false}
          rows={6}
          value={sample}
          aria-invalid={result?.ok === false}
          aria-describedby={id + "-description"}
          aria-errormessage={result?.ok === false ? id + "-result" : undefined}
          className="min-w-0 font-mono text-sm [overflow-wrap:anywhere]"
          onKeyDown={(event) => {
            if (event.key === "Escape") event.stopPropagation();
          }}
          onChange={(event) => {
            setSample(event.target.value);
            setResult(null);
          }}
        />
        <p id={id + "-description"}>
          This checks the fields locally. It creates no receipt, run or reply.
        </p>
        <Button className={hit} onClick={check}>
          Check sample locally
        </Button>
        <p id={id + "-result"} role="status" aria-atomic="true">
          {result?.ok
            ? "Sample matches v" +
              version +
              ". Signing and live delivery remain untested."
            : result && "Local check failed. " + result.error}
        </p>
        {result?.ok === false && (
          <div className="space-y-2">
            <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {example}
            </pre>
            <Button
              className={hit}
              variant="outline"
              onClick={() => {
                setSample(example);
                setResult(null);
                editor.current?.focus();
              }}
            >
              Use corrected sample
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

export function WebhookPanel({ hookId }: { hookId: string }) {
  const rpc = useRpc<typeof webhookContract>();
  const draft = useRef<Draft | null>(null);
  const [refresh, setRefresh] = useState(0);

  const [state, setState] = useState<
    { phase: "loading" | "failed" } | { phase: "ready"; view: WebhookView }
  >({ phase: "loading" });

  useEffect(() => {
    let active = true;
    void rpc.call("bot_webhook_read", { hookId }).then(
      (view) => {
        if (!active) return;
        const definition = readWebhookDefinition(view?.definition);
        setState(
          definition &&
            definition.hookId === hookId &&
            /^[a-f0-9]{64}$/u.test(view.scope) &&
            Object.hasOwn(connection, view.status) &&
            Number.isSafeInteger(view.receiptCount) &&
            view.receiptCount >= 0 &&
            (view.last === null ||
              (view.last &&
                Object.hasOwn(outcomes, view.last.outcome) &&
                Number.isSafeInteger(view.last.at)))
            ? { phase: "ready", view: { ...view, definition } }
            : { phase: "failed" },
        );
      },
      () => {
        if (active) setState({ phase: "failed" });
      },
    );

    return () => {
      active = false;
    };
  }, [hookId, rpc, refresh]);

  if (state.phase === "loading") return <p role="status">Checking webhook…</p>;

  return (
    <div className="space-y-3">
      {state.phase === "ready" ? (
        <WebhookSample key={state.view.scope} draft={draft} view={state.view} />
      ) : (
        <p role="status">
          Webhook unavailable. Review your access and check again.
        </p>
      )}
      <Button
        className={hit}
        variant="outline"
        onClick={() => setRefresh((value) => value + 1)}
      >
        Refresh live status
      </Button>
    </div>
  );
}
