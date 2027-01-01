// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { systemRow } from "@/test/fixtures/thread-timeline-rows";
import { suppressTrailingTerminalErrorRows } from "./ThreadDetailView";

describe("suppressTrailingTerminalErrorRows", () => {
  const olderError = systemRow({
    id: "sys_older_err",
    threadId: "thr_1",
    systemKind: "error",
  });

  const middleOk = systemRow({
    id: "sys_mid_ok",
    threadId: "thr_1",
    systemKind: "operation",
    operationKind: "generic",
  });

  const trailingReconnect = systemRow({
    id: "sys_trailing_reconnect",
    threadId: "thr_1",
    systemKind: "reconnect",
  });

  const trailingInterrupt = systemRow({
    id: "sys_trailing_interrupt",
    threadId: "thr_1",
    systemKind: "operation",
    operationKind: "thread-interrupted",
  });

  const trailingError = systemRow({
    id: "sys_trailing_error",
    threadId: "thr_1",
    systemKind: "error",
  });

  it("strips consecutive trailing error, reconnect, and interruption rows when active", () => {
    const rows = [
      olderError,
      middleOk,
      trailingReconnect,
      trailingInterrupt,
      trailingError,
    ];

    const filtered = suppressTrailingTerminalErrorRows(rows, true);

    expect(filtered.recoverySourceRows).toBe(rows);
    expect(filtered.timelineRows.map((row) => row.id)).toEqual([
      "sys_older_err",
      "sys_mid_ok",
    ]);
  });

  it("preserves all rows when the unified recovery card is inactive", () => {
    const rows = [middleOk, trailingError];

    expect(suppressTrailingTerminalErrorRows(rows, false).timelineRows).toBe(
      rows,
    );
  });
});
