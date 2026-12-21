import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { expect, it } from "vitest";
import { selectComposerChildThreads } from "./child-thread-activity";

it("keeps live child threads and puts requests for input first, including idle children", () => {
  const entries = [
    makeThreadListEntry({
      id: "thr_run",
      runtime: { displayStatus: "active" },
    }),
    makeThreadListEntry({ id: "thr_done" }),
    makeThreadListEntry({
      id: "thr_fork",
      originKind: "fork",
      runtime: { displayStatus: "active" },
    }),
    makeThreadListEntry({
      id: "thr_handoff",
      originKind: "handoff",
      hasPendingInteraction: true,
    }),
    makeThreadListEntry({
      id: "thr_host",
      runtime: { displayStatus: "waiting-for-host" },
    }),
    makeThreadListEntry({
      id: "thr_ask",
      projectId: "proj_parent",
      hasPendingInteraction: true,
      title: null,
      titleFallback: "Check changes",
    }),
    makeThreadListEntry({
      id: "thr_provision",
      runtime: { displayStatus: "provisioning" },
    }),
    makeThreadListEntry({
      id: "thr_start",
      runtime: { displayStatus: "starting" },
    }),
  ];

  const children = selectComposerChildThreads(entries);
  expect(children.map((child) => child.id)).toEqual([
    "thr_ask",
    "thr_run",
    "thr_host",
    "thr_provision",
    "thr_start",
  ]);
  expect(children[0]).toMatchObject({
    href: "/projects/proj_parent/threads/thr_ask",
    title: "Check changes",
    hasPendingInteraction: true,
  });
  expect(children[2]?.displayStatus).toBe("waiting-for-host");
});
