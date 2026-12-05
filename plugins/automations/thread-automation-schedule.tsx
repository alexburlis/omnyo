import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import {
  formatAutomationTrigger,
  formatScheduleStatusLabel,
} from "./lib/format-schedule";
import type { automationRpcContract } from "./src/rpc";
import type { ThreadAutomationSchedules } from "./src/rpc-types";

export function ThreadAutomationSchedule({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof automationRpcContract>();
  const request = useRef(0);

  const [state, setState] = useState<{
    threadId: string;
    schedules: ThreadAutomationSchedules | null;
  } | null>(null);

  const refresh = useCallback(() => {
    const generation = ++request.current;
    void rpc.call("automations_threadSchedules", { threadId }).then(
      (schedules) => {
        if (request.current === generation) setState({ threadId, schedules });
      },
      () => {
        if (request.current === generation)
          setState({ threadId, schedules: null });
      },
    );
  }, [rpc, threadId]);

  useEffect(() => {
    refresh();

    return () => {
      request.current += 1;
    };
  }, [refresh]);
  useRealtime("automations", refresh);

  if (state?.threadId !== threadId || state.schedules?.length === 0) {
    return null;
  }

  return (
    <section className="space-y-1.5" aria-label="Schedule">
      <h3 className="text-xs font-medium text-subtle-foreground">Schedule</h3>
      {state.schedules === null ? (
        <p className="text-xs text-muted-foreground">Schedule unavailable</p>
      ) : (
        <ul className="space-y-2">
          {state.schedules.map((schedule) => (
            <li key={schedule.id} className="min-w-0">
              <p className="truncate text-sm font-medium">{schedule.name}</p>
              <p className="text-xs text-muted-foreground">
                {formatAutomationTrigger(schedule.trigger)} ·{" "}
                {formatScheduleStatusLabel(schedule)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
