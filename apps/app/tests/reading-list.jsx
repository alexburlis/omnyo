import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ReadingList, CollectionHistory } from "@omnyo/shared-ui/resource-list";
import { nextFrame } from "./overlay-interactions.mjs";

export async function checkReadingList() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let snapshot;

  const slot = {
    readEntry: () => snapshot,
    write: (value) => {
      snapshot = value;
    },
  };

  const history = () => slot;
  const prefix = Array.from({ length: 10 }, (_, i) => "early" + i);
  const suffix = Array.from({ length: 12 }, (_, i) => "late" + i);
  const initial = ["A", "B", "C", "D"];
  const view = () => host.querySelector("[data-reading-list]");
  const item = (id) => host.querySelector('[data-reading-row="' + id + '"]');

  const y = (id) =>
    item(id).getBoundingClientRect().top - view().getBoundingClientRect().top;

  function show(
    group,
    working = [],
    pending = false,
    before = prefix,
    explicit = false,
  ) {
    flushSync(() =>
      root.render(
        <CollectionHistory.Provider value={history}>
          <ReadingList
            name="fixture"
            pending={pending}
            position={explicit ? null : undefined}
            style={{
              height: 160,
              width: 300,
              overflowY: "auto",
              overflowAnchor: "none",
            }}
          >
            {[
              ["earlier", before],
              ["needs", group],
              ["working", working],
              ["later", suffix],
            ].map(
              ([key, ids]) =>
                ids.length > 0 && (
                  <section key={key} data-reading-group={key}>
                    {ids.map((id) => (
                      <button
                        type="button"
                        key={id}
                        style={{ display: "block", height: 40 }}
                        data-reading-row={id}
                      >
                        {id}
                      </button>
                    ))}
                  </section>
                ),
            )}
          </ReadingList>
        </CollectionHistory.Provider>,
      ),
    );
  }

  const leave = () => flushSync(() => root.render(null));

  async function stable(id, offset) {
    for (let i = 0; i < 3; i++) {
      await nextFrame();

      if (Math.abs(y(id) - offset) > 0.5)
        throw new Error(
          "Reading position jumped on frame " +
            i +
            " for " +
            id +
            " from " +
            offset +
            " to " +
            y(id),
        );
    }
  }

  try {
    show(initial, ["other"]);
    view().scrollTop = 392;
    await nextFrame();
    await nextFrame();
    const offset = y("B");
    item("B").focus({ preventScroll: true });
    item("B").click();
    leave();
    const saved = snapshot;

    for (const [group, working, expected] of [
      [initial, [], "B"],
      [["A", "C", "D"], ["B"], "C"],
      [["A", "D"], ["B", "C"], "D"],
      [["A"], ["B"], "A"],
      [[], ["B"], suffix[0]],
      [[], ["B", "other"], "other"],
    ]) {
      snapshot = saved;
      show([], [], true, []);
      await nextFrame();
      show(group, working, false, ["new", ...prefix]);
      await stable(expected, offset);

      if (document.activeElement !== item(expected))
        throw new Error("Focus did not follow " + expected);
      show(group, working, false, ["arrival", "new", ...prefix]);
      await stable(expected, offset);
      leave();
    }

    snapshot = saved;
    show([], [], true, []);
    view().dispatchEvent(new WheelEvent("wheel"));
    await nextFrame();
    show(initial);
    await stable(prefix[0], 0);
    leave();
    snapshot = saved;
    show(initial, [], false, prefix, true);
    await stable(prefix[0], 0);
  } finally {
    root.unmount();
    host.remove();
  }
}
