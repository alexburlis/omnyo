import { useEffect, useRef, useState } from "react";
import { useSdk } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";

interface Props {
  sourceThreadId: string;
  sourceSeqEnd: number;
  text: string;
}

const uuid =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

function fields(
  value: unknown,
  keys: string[],
): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    throw new Error("Invalid selection receipt.");
}

const created = {
  parse(value: unknown) {
    fields(value, ["selectionKey"]);
    const { selectionKey } = value;

    if (typeof selectionKey !== "string" || !uuid.test(selectionKey))
      throw new Error("Invalid selection key.");

    return { selectionKey };
  },
};

type View = {
  operationKey: string;
  recipient: string;
  destination: string;
  excerpt: string;
  status: "preview" | "pending" | "complete";
  result: string | null;
};

const selection = {
  parse(value: unknown): View {
    fields(value, [
      "operationKey",
      "recipient",
      "destination",
      "excerpt",
      "status",
      "result",
    ]);

    const { operationKey, recipient, destination, excerpt, status, result } =
      value;

    if (
      typeof operationKey !== "string" ||
      !uuid.test(operationKey) ||
      typeof recipient !== "string" ||
      typeof destination !== "string" ||
      typeof excerpt !== "string" ||
      (status !== "preview" && status !== "pending" && status !== "complete") ||
      (result !== null && typeof result !== "string")
    )
      throw new Error("Invalid selection receipt.");

    return { operationKey, recipient, destination, excerpt, status, result };
  },
};

const action = "min-h-7 h-auto whitespace-normal pointer-coarse:min-h-11";

const area = "min-h-20 w-full rounded-md border bg-background p-2 text-sm";

export function AskAboutReply(props: Props) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        className={action}
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "Close selection" : "Ask about selection"}
      </Button>
      {open && <Selection {...props} />}
    </>
  );
}

function Selection({ sourceThreadId, sourceSeqEnd, text }: Props) {
  const sdk = useSdk();
  const [excerpt, select] = useState("");
  const [view, show] = useState<View>();
  const [question, edit] = useState("");
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  async function review() {
    if (current.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;
    wait(true);
    warn("");

    try {
      const pluginId = "side-chat";
      const { plugins } = await sdk.plugins.list({ signal });
      const plugin = plugins.find((p) => p.id === pluginId);

      if (
        !plugin?.enabled ||
        plugin.status !== "running" ||
        plugin.isOrphanedBuiltin ||
        (!plugin.official && plugin.provenance !== "builtin")
      ) {
        warn("Enable the official Side Chat plugin to review your selection.");

        return;
      }

      const operationKey =
        view?.operationKey ??
        (
          await sdk.plugins.callRpc({
            pluginId,
            method: "createSideChat",
            signal,
            input: {
              sourceThreadId,
              sourceSeqEnd,
              anchorText: excerpt,
              protectedReply: true,
            },
            outputSchema: created,
          })
        ).selectionKey;

      const next = await sdk.plugins.callRpc({
        pluginId,
        method: "privateSelection",
        signal,
        input: {
          operationKey,
          ...(view?.status === "preview" && { question }),
        },
        outputSchema: selection,
      });

      if (next.operationKey !== operationKey || next.excerpt !== excerpt)
        throw new Error("Selection changed.");

      if (!signal.aborted) show(next);
    } catch {
      if (!signal.aborted)
        warn(
          view
            ? "Check your access and the original worker receipt before retrying."
            : "Select a unique passage and check access to the private reply.",
        );
    } finally {
      if (!signal.aborted) {
        current.current = null;
        wait(false);
      }
    }
  }

  return (
    <section
      className="my-2 flex flex-col gap-2 rounded-md border p-3"
      aria-label="Private Side Chat"
    >
      {view ? (
        <>
          <p>
            {view.recipient} · {view.destination}
          </p>
          <blockquote className="whitespace-pre-wrap border-l-2 pl-2">
            {excerpt}
          </blockquote>
          {view.status === "preview" ? (
            <>
              <p>
                One private turn sends this passage and your question. Your chat
                history stays here.
              </p>
              <label>
                Question
                <textarea
                  className={area}
                  value={question}
                  maxLength={4000}
                  disabled={busy}
                  onChange={(e) => edit(e.target.value)}
                />
              </label>
            </>
          ) : (
            <p role="status">
              {view.status === "pending"
                ? "Waiting for the worker receipt."
                : view.result}
            </p>
          )}
        </>
      ) : (
        <label>
          Select a passage from the reply
          <textarea
            className={area}
            readOnly
            value={text}
            disabled={busy}
            onSelect={(event) => {
              const { selectionStart, selectionEnd } = event.currentTarget;
              select(text.slice(selectionStart, selectionEnd));
            }}
          />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {view?.status !== "complete" && (
        <Button
          className={action}
          disabled={
            busy ||
            (view
              ? view.status === "preview" && !question.trim()
              : !excerpt.trim() || excerpt.length > 16000)
          }
          onClick={() => void review()}
        >
          {!view
            ? "Review selection"
            : view.status === "preview"
              ? "Ask privately"
              : "Check reply"}
        </Button>
      )}
    </section>
  );
}
