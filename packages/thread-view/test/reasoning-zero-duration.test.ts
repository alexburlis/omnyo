import { describe, expect, it } from "vitest";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import { createEventProjectionCheckpoint } from "../src/build-event-projection.js";
import {
  createTimelineEventFactory,
  fromRows,
  renderTimelineFixture,
} from "./timeline-test-harness.js";

describe("completed reasoning duration", () => {
  it.each([
    { completedAt: 4_000, title: "Thought" },
    { completedAt: 3_000, title: "Thought" },
    { completedAt: 4_500, title: "Thought for 500ms" },
  ])(
    "renders $title when completion is $completedAt",
    ({ completedAt, title }) => {
      const event = createTimelineEventFactory({ threadId: "thread-1" });
      const persistedAt = 4_000;

      const timeline = renderTimelineFixture({
        events: [
          event.turnStarted({ createdAt: 0 }),
          event.reasoningStarted({
            createdAt: persistedAt,
            itemId: "reasoning-1",
          }),
          event.reasoningDelta({
            createdAt: persistedAt,
            delta: "Checking the projection.",
            itemId: "reasoning-1",
          }),
          event.reasoningCompleted({
            createdAt: completedAt,
            itemId: "reasoning-1",
            text: "Checked the projection.",
          }),
          event.turnCompleted({ createdAt: 5_000 }),
        ],
        projectionOptions: {
          threadStatus: "idle",
          turnMessageDetail: "summary",
        },
      });

      const reasoning = timeline.messages.find(
        (message) =>
          message.kind === "operation" &&
          message.detail === "Checked the projection.",
      );

      expect(reasoning).toMatchObject({
        completedAt,
        startedAt: persistedAt,
        title,
      });
      expect(timeline.text).toContain(`── ${title}\n`);
      expect(timeline.text).not.toContain("Thought for 0ms");
    },
  );

  it("releases open reasoning entries and delta text when a turn settles without item completion", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const baseEvents = [
      event.turnStarted({ createdAt: 0 }),
      event.reasoningStarted({
        createdAt: 1_000,
        itemId: "reasoning-1",
      }),
      event.reasoningDelta({
        createdAt: 1_500,
        delta: "Reasoning delta that never gets item/completed.",
        itemId: "reasoning-1",
      }),
      event.turnCompleted({ createdAt: 2_000 }),
    ];

    const projectionOptions = {
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      includeDiagnosticOperations: false,
      threadName: "Test",
      threadStatus: "idle" as const,
      turnMessageDetail: "summary" as const,
    };

    const checkpoint = createEventProjectionCheckpoint(
      fromRows(baseEvents),
      projectionOptions,
    );

    expect(checkpoint.state.openReasoningByKey.size).toBe(0);
    expect(checkpoint.state.settledReasoningByKey.size).toBe(1);

    const updatedCheckpoint = createEventProjectionCheckpoint(
      fromRows([
        ...baseEvents,
        event.reasoningDelta({
          createdAt: 2_500,
          delta: "Late trailing delta.",
          itemId: "reasoning-1",
        }),
      ]),
      projectionOptions,
    );

    expect(updatedCheckpoint.state.openReasoningByKey.size).toBe(0);
    expect(updatedCheckpoint.state.settledReasoningByKey.size).toBe(1);
    expect(
      updatedCheckpoint.state.messages.filter(
        (message) =>
          message.kind === "operation" && message.opType === "reasoning",
      ),
    ).toEqual(
      checkpoint.state.messages.filter(
        (message) =>
          message.kind === "operation" && message.opType === "reasoning",
      ),
    );
  });
});
