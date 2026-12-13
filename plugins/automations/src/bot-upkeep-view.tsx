import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { z } from "zod";
import type { upkeepContract } from "./bot-upkeep.js";
import type { Choice } from "./bot-suggestion-contract.js";
import {
  MaintenanceSetting,
  messages,
  Schedule,
} from "./bot-maintenance-view.js";

type Input = z.infer<typeof upkeepContract.botUpkeep.input>;

type State = z.infer<typeof upkeepContract.botUpkeep.output>;

type Action = Input["action"];

const days = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const control =
  "min-h-7 pointer-coarse:min-h-11 rounded-md border border-border bg-background px-2";

function Plan({ choice, action }: { choice: Choice; action: Action }) {
  const { name, project, ...target } = choice;
  const rpc = useRpc<typeof upkeepContract>();
  const [data, set] = useState<State>();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const [weekday, day] = useState(1);
  const [time, hour] = useState("09:00");

  const [timezone, zone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );

  const ticket = useRef(0);

  async function send(command: Input["command"]) {
    if (busy) return;

    const revision =
      command === "disable"
        ? data?.active?.review.revision
        : data?.proposed?.review.revision;

    if ((command === "enable" || command === "disable") && !revision) return;
    const seq = ++ticket.current;
    wait(true);
    warn("");
    const base = { target, action };

    try {
      const next = await rpc.call(
        "botUpkeep",
        command === "status"
          ? { ...base, command }
          : command === "disable"
            ? { ...base, command, revision: revision! }
            : command === "enable"
              ? {
                  ...base,
                  command,
                  revision: revision!,
                  weekday,
                  time,
                  timezone,
                }
              : { ...base, command, weekday, time, timezone },
      );

      if (seq !== ticket.current) return;
      set(next);

      if (command === "status" && next.active) {
        day(next.active.review.weekday);
        hour(next.active.review.time);
        zone(next.active.review.timezone);
      }
    } catch {
      if (seq !== ticket.current) return;
      set(
        command === "preview" && data ? { ...data, proposed: null } : undefined,
      );
      warn(
        command === "preview"
          ? "Check the schedule, private background limit and included Codex account." +
              (action === "cleanup" ? " Enable Reflection in Knowledge." : "")
          : "Couldn’t confirm the schedule. Refresh to check the current status.",
      );
    } finally {
      if (seq === ticket.current) wait(false);
    }
  }

  const refresh = useEffectEvent(() => send("status"));

  const cancel = useEffectEvent(() => {
    ticket.current++;
  });

  useEffect(() => {
    void refresh();

    return cancel;
  }, []);
  const label = action === "cleanup" ? "Memory cleanup" : "Suggestion ranking";

  const clear = () => {
    if (data) set({ ...data, proposed: null });
    warn("");
  };

  return (
    <fieldset
      disabled={busy}
      className="space-y-2 border-t border-border py-3 text-sm"
    >
      <legend className="font-semibold">{label}</legend>
      {data && (
        <>
          <p>
            {data.active ? "On" : "Off"} ·{" "}
            {action === "cleanup"
              ? "Review proposed changes in Knowledge."
              : "Reorder the private suggestions already available."}
          </p>
          <div className="flex flex-wrap gap-2">
            <label>
              Day{" "}
              <select
                className={control}
                value={weekday}
                onChange={(e) => {
                  clear();
                  day(Number(e.target.value));
                }}
              >
                {days.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Time{" "}
              <input
                className={control}
                type="time"
                value={time}
                onChange={(e) => {
                  clear();
                  hour(e.target.value);
                }}
              />
            </label>
            <label>
              Time zone{" "}
              <input
                className={control}
                value={timezone}
                onChange={(e) => {
                  clear();
                  zone(e.target.value);
                }}
              />
            </label>
          </div>
          <Button
            variant="outline"
            className={control}
            disabled={!time || !timezone}
            onClick={() => void send("preview")}
          >
            Preview {label.toLowerCase()}
          </Button>
          {data.proposed ? (
            <MaintenanceSetting
              key={data.proposed.review.revision}
              project={project}
              recipient={name + " · private"}
              current={data.active}
              proposed={data.proposed}
              status={data.status}
              onStop={() => void send("disable")}
              onReview={() => void send("enable")}
            />
          ) : (
            data.active && (
              <>
                <Schedule value={data.active} />
                <p role="status">{messages[data.status]}</p>
                <Button
                  variant="ghost"
                  className={control}
                  onClick={() => void send("disable")}
                >
                  Turn off {label.toLowerCase()}
                </Button>
              </>
            )
          )}
        </>
      )}
      <p role="status">{busy ? "Checking…" : error}</p>
      {error && (
        <Button
          className={control}
          variant="outline"
          onClick={() => void send("status")}
        >
          Refresh
        </Button>
      )}
    </fieldset>
  );
}

export function Upkeep({ choice }: { choice: Choice }) {
  const [open, show] = useState(false);

  return (
    <details onToggle={(e) => show(e.currentTarget.open)}>
      <summary className="cursor-pointer min-h-7 pointer-coarse:min-h-11">
        Weekly upkeep
      </summary>
      {open && (
        <>
          <Plan choice={choice} action="cleanup" />
          <Plan choice={choice} action="ranking" />
        </>
      )}
    </details>
  );
}
