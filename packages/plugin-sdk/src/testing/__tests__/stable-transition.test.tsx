// @vitest-environment jsdom
import { Profiler } from "react";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { assertStableTransition } from "../app.js";

function rename(intermediate: string[], forbidden = false, finish = "New") {
  let update: (labels: string[], empty: boolean) => void;
  let emptyState = false;

  return assertStableTransition({
    targets: [
      {
        name: "row",
        elements: () => document.querySelectorAll("strong"),
        from: "Old",
        to: "New",
      },
    ],
    forbiddenStates: { empty: () => emptyState },
    mount(onCommit) {
      function view(labels: string[]) {
        return (
          <Profiler id="test" onRender={onCommit}>
            {labels.map((label, index) => (
              <strong key={index}>{label}</strong>
            ))}
          </Profiler>
        );
      }

      const root = render(view(["Old"]));
      update = (labels, empty) => {
        emptyState = empty;
        root.rerender(view(labels));
      };

      return root.unmount;
    },
    async during() {
      update(intermediate, forbidden);
      update([finish], false);

      if (intermediate[0] === "New") update(["New"], false);
    },
  });
}

it("allows repeated cached and confirmed commits", async () => {
  await rename(["Old"]);
  await rename(["New"]);
});

it.each([
  { labels: [], reason: "found 0" },
  { labels: ["Old", "New"], reason: "found 2" },
  { labels: ["Loading"], reason: 'saw "Loading"' },
])(
  "retains a single bad commit after recovery: $reason",
  async ({ labels, reason }) => {
    await expect(rename(labels)).rejects.toThrow(reason);
  },
);

it("rejects transient empty states, stale reversions and missing refreshes", async () => {
  await expect(rename(["Old"], true)).rejects.toThrow("forbidden state: empty");
  await expect(rename(["New"], false, "Old")).rejects.toThrow(
    'expected "New", saw "Old"',
  );
  await expect(rename(["Old"], false, "Old")).rejects.toThrow("final");
});
