import { describe, expect, it } from "vitest";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import {
  appendEventProjectionCheckpoint,
  buildEventProjection,
  createEventProjectionCheckpoint,
  materializeEventProjectionCheckpoint,
} from "../src/build-event-projection.js";
import {
  createTimelineEventFactory,
  fromRows,
} from "./timeline-test-harness.js";

describe("reasoning delta incremental checkpoint", () => {
  it("appends reasoning textDelta and summaryTextDelta incrementally with identical projection output", () => {
    const event = createTimelineEventFactory({ threadId: "thread-r1" });

    const projectionOptions = {
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      includeDiagnosticOperations: false,
      threadName: "Test",
      threadStatus: "active" as const,
      turnMessageDetail: "summary" as const,
    };

    const baseRows = [
      event.turnStarted({ createdAt: 100 }),
      event.reasoningStarted({ createdAt: 200, itemId: "r-1" }),
    ];

    const delta1 = [
      event.reasoningDelta({
        createdAt: 300,
        delta: "First line\n",
        itemId: "r-1",
      }),
    ];

    const delta2 = [
      event.reasoningDelta({
        createdAt: 400,
        delta: "Second line\n",
        itemId: "r-1",
      }),
    ];

    const summaryDelta = [
      {
        ...event.reasoningDelta({
          createdAt: 500,
          delta: "Summary line\n",
          itemId: "r-1",
        }),
        type: "item/reasoning/summaryTextDelta" as const,
      },
    ];

    const checkpoint = createEventProjectionCheckpoint(
      fromRows(baseRows),
      projectionOptions,
    );

    expect(appendEventProjectionCheckpoint(checkpoint, fromRows(delta1))).toBe(
      true,
    );
    expect(appendEventProjectionCheckpoint(checkpoint, fromRows(delta2))).toBe(
      true,
    );
    expect(
      appendEventProjectionCheckpoint(checkpoint, fromRows(summaryDelta)),
    ).toBe(true);

    const incremental = materializeEventProjectionCheckpoint(checkpoint);

    const full = buildEventProjection(
      fromRows([...baseRows, ...delta1, ...delta2, ...summaryDelta]),
      projectionOptions,
    );

    expect(incremental).toEqual(full);
  });

  it("appends item/plan/delta incrementally with identical projection output", () => {
    const event = createTimelineEventFactory({ threadId: "thread-plan-1" });

    const projectionOptions = {
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      includeDiagnosticOperations: false,
      threadName: "Plan Test",
      threadStatus: "active" as const,
      turnMessageDetail: "summary" as const,
    };

    const baseRows = [event.turnStarted({ createdAt: 100 })];

    const planDelta1 = [
      {
        ...event.assistantDelta({
          createdAt: 200,
          delta: "Step 1\n",
          itemId: "plan-1",
        }),
        type: "item/plan/delta" as const,
      },
    ];

    const planDelta2 = [
      {
        ...event.assistantDelta({
          createdAt: 300,
          delta: "Step 2\n",
          itemId: "plan-1",
        }),
        type: "item/plan/delta" as const,
      },
    ];

    const checkpoint = createEventProjectionCheckpoint(
      fromRows(baseRows),
      projectionOptions,
    );

    expect(
      appendEventProjectionCheckpoint(checkpoint, fromRows(planDelta1)),
    ).toBe(true);
    expect(
      appendEventProjectionCheckpoint(checkpoint, fromRows(planDelta2)),
    ).toBe(true);

    const incremental = materializeEventProjectionCheckpoint(checkpoint);

    const full = buildEventProjection(
      fromRows([...baseRows, ...planDelta1, ...planDelta2]),
      projectionOptions,
    );

    expect(incremental).toEqual(full);
  });
});
