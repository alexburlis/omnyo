import { z } from "zod";
import { useId, useRef, useState, useLayoutEffect } from "react";
import { experimental_useAppNavigate, useRpc } from "@omnyo/plugin-sdk/app";
import type { InvestigationAction, InvestigationView } from "@omnyo/plugin-sdk";
import { Button } from "@omnyo/shared-ui/button";
import type { watchContract } from "../bot-watch-contract.js";
import { InvestigationPanel } from "./investigation.js";

function command(raw: string) {
  try {
    return z
      .tuple([z.string().startsWith("/").max(1024)], z.string().min(1).max(1024))
      .refine((v) => v.length <= 64)
      .parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

const control =
  "min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11 h-auto max-w-full whitespace-normal text-xs";

const field =
  "min-h-8 max-sm:min-h-11 pointer-coarse:min-h-11 block w-full min-w-0 rounded-md border border-border bg-background px-2 text-xs";

type Props = Pick<InvestigationAction, "watchId" | "head" | "revision" | "epoch"> & {
  taskId?: string | undefined;
  name: string;
  history: boolean;
};

export function InvestigationEntry({ name, history, taskId, ...target }: Props) {
  const rpc = useRpc<typeof watchContract>();
  const nav = experimental_useAppNavigate();
  const [view, set] = useState<InvestigationView | null>(null);
  const [home, setHome] = useState(false);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const [editing, edit] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const prepare = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);
  const errorId = useId();
  useLayoutEffect(() => {
    if (view) heading.current?.focus();
  }, [view]);
  useLayoutEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  async function run(action: InvestigationAction["action"], toHome = home) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    warn("");

    try {
      const next = await rpc.call("privateInvestigation", {
        ...target,
        action,
        ...(taskId && { taskId }),
        home: toHome,
      });

      if (
        next.kind !== "held" &&
        (next.head !== target.head || !next.checks.some((c) => c.revision === target.revision))
      )
        throw new Error("The failure changed.");
      set(next);
      edit(false);
    } catch {
      set({
        kind: "held",
        reason: "The private result could not be verified.",
        recovery: "Refresh the original request and check access before trying again.",
      });
    } finally {
      lock.current = false;
      wait(false);
    }
  }

  function close() {
    if (busy) return;
    edit(false);
    set(null);
    warn("");
    trigger.current?.focus();
  }

  const current = view?.kind === "report" && !view.historical;

  return (
    <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
      <Button
        className={control}
        variant="outline"
        ref={trigger}
        disabled={busy}
        aria-expanded={!!view}
        aria-label={(history ? "View private result for " : "Investigate ") + name}
        onClick={() => (view ? close() : run(history ? { kind: "status" } : { kind: "review" }))}
      >
        {view ? "Close investigation" : history ? "View private result" : "Investigate"}
      </Button>
      {busy && !view && <p role="status">Checking private access…</p>}
      {view && (
        <section
          aria-label={"Investigation for " + name}
          className="space-y-2 rounded-md border border-border p-3"
          onKeyDown={(event) => {
            if (event.key !== "Escape" || busy) return;
            event.stopPropagation();

            if (editing) {
              edit(false);
              prepare.current?.focus();

              return;
            }

            close();
          }}
        >
          <h4 tabIndex={-1} ref={heading} className="font-semibold">
            {name} · Only you {taskId && "· Work assignment " + taskId}
          </h4>
          {(view.kind === "finding" || view.kind === "held") && (
            <fieldset disabled={busy} className="min-w-0 space-y-1">
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  checked={home}
                  onChange={(e) => {
                    setHome(e.target.checked);
                    void run({ kind: "review" }, e.target.checked);
                  }}
                />
                Send the result to my existing private bot home
              </label>
              {view.kind === "held" && (
                <Button
                  className={control}
                  variant="outline"
                  onClick={() => run({ kind: "review" })}
                >
                  Review destination
                </Button>
              )}
            </fieldset>
          )}
          <InvestigationPanel
            view={view}
            onAction={async (a) => {
              if (a.kind === "preview") {
                if (current && a.head === target.head)
                  nav.toPluginPanel("tasks", {
                    subPath: "work/all?finding=" + target.head + "." + target.revision,
                  });

                return;
              }

              await run(
                a.kind === "refresh"
                  ? { kind: "status" }
                  : { kind: a.kind, decisionId: a.decisionId },
              );
            }}
          />
          {current && view.kind === "report" && !view.edit && (
            <>
              <Button
                ref={prepare}
                className={control}
                variant="outline"
                disabled={busy}
                onClick={() => edit(!editing)}
              >
                Request a local fix
              </Button>
              {editing && (
                <form
                  className="min-w-0 space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    const file = String(data.get("file")).trim();

                    if (
                      !file ||
                      file.startsWith("/") ||
                      file.split("/").some((part) => !part || [".", "..", ".git"].includes(part))
                    ) {
                      warn("Enter one relative file path from the pull request.");
                      input.current?.focus();

                      return;
                    }

                    const test = command(String(data.get("command")));

                    if (!test) {
                      warn("Use a JSON array starting with an absolute executable path.");
                      e.currentTarget.querySelector<HTMLInputElement>('[name="command"]')?.focus();

                      return;
                    }

                    void run({ kind: "prepare-edit", file, test });
                  }}
                >
                  <p>
                    Review one changed file and a read-only test. Requires GitHub changes access. No
                    setup or publishing.
                  </p>
                  <label>
                    File in this pull request
                    <input name="file" ref={input} className={field} aria-describedby={errorId} />
                  </label>
                  <label>
                    Test command and arguments (JSON array)
                    <input name="command" className={field} aria-describedby={errorId} />
                  </label>
                  <p id={errorId} role="alert">
                    {error}
                  </p>
                  <Button type="submit" className={control} disabled={busy}>
                    Review local fix
                  </Button>
                </form>
              )}
            </>
          )}
          {!history && (current || view.kind === "patch") && (
            <Button
              className={control}
              variant="ghost"
              disabled={busy}
              onClick={() => run({ kind: "retry" })}
            >
              Review another attempt
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
