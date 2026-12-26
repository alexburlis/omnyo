import type { ThreadListEntry } from "@omnyo/domain";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  restoreCachedThreadLists,
  restoreRemovedThreadEntries,
} from "./thread-list-cache-data";

function restoreByScanning(
  current: ThreadListEntry[],
  previous: ThreadListEntry[],
  threadIds: ReadonlySet<string>,
): ThreadListEntry[] {
  const restored = [...current];
  let insertionIndex = restored.length;

  for (let index = previous.length - 1; index >= 0; index--) {
    const thread = previous[index]!;
    const currentIndex = restored.findIndex((entry) => entry.id === thread.id);

    if (currentIndex >= 0) {
      insertionIndex = currentIndex;
    } else if (threadIds.has(thread.id)) {
      restored.splice(insertionIndex, 0, thread);
    }
  }

  return restored;
}

function rows(ids: string) {
  return Array.from(ids, (id) => makeThreadListEntry({ id }));
}

describe("restoreRemovedThreadEntries", () => {
  it("preserves live edits and inserts before the first matching successor after a reorder", () => {
    const previous = rows("abcdef");
    const current = rows("xdda");

    const restored = restoreRemovedThreadEntries(
      current,
      previous,
      new Set("abcef"),
    );

    expect(restored.map(({ id }) => id)).toEqual([..."xbcddaef"]);
    expect(restored[1]).toBe(previous[1]);
    expect(restored[3]).toBe(current[1]);
    expect(restored[5]).toBe(current[3]);
    expect(current.map(({ id }) => id)).toEqual([..."xdda"]);
    expect(previous.map(({ id }) => id)).toEqual([..."abcdef"]);
  });

  it("matches the original order and row identities for every short input including duplicate IDs", () => {
    const sequences = [""];

    for (const sequence of sequences) {
      if (sequence.length < 3) {
        for (const id of "abc") sequences.push(sequence + id);
      }
    }

    const selections = ["", "a", "b", "c", "ab", "ac", "bc", "abc"].map(
      (ids) => new Set(ids),
    );

    for (const current of sequences.map(rows)) {
      for (const previous of sequences.map(rows)) {
        for (const selected of selections) {
          const expected = restoreByScanning(current, previous, selected);

          const actual = restoreRemovedThreadEntries(
            current,
            previous,
            selected,
          );

          expect(actual).not.toBe(current);
          expect(actual).toHaveLength(expected.length);
          expect(actual.every((row, index) => row === expected[index])).toBe(
            true,
          );
        }
      }
    }
  });

  it.each(["64", "elsewhere"])(
    "bounds ID reads when restoring a single thread %s",
    (threadId) => {
      let reads = 0;

      const previous = Array.from({ length: 128 }, (_, index) => ({
        ...makeThreadListEntry(),
        get id() {
          reads++;

          return String(index);
        },
      }));

      const current = previous.filter(({ id }) => id !== threadId);
      reads = 0;

      const restored = restoreRemovedThreadEntries(
        current,
        previous,
        new Set([threadId]),
      );

      expect(restored).toHaveLength(previous.length);
      expect(reads).toBeLessThan(10 * previous.length);
    },
  );
});

it("restores only missing rows on their original pages and retains concurrent additions", () => {
  const queryClient = new QueryClient();
  const queryKey = ["threads"];
  const data = { pages: [rows("ab"), rows("cd")], pageParams: [0, 1] };

  const current = {
    pages: [rows("xb"), rows("dy"), rows("z")],
    pageParams: [0, 1, 2],
  };

  queryClient.setQueryData(queryKey, current, { updatedAt: 123 });

  restoreCachedThreadLists(queryClient, [{ queryKey, data }], new Set("ac"));

  const restored =
    queryClient.getQueryData<InfiniteData<ThreadListEntry[]>>(queryKey);

  expect(
    restored?.pages.map((page) => page.map(({ id }) => id).join("")),
  ).toEqual(["xab", "cdy", "z"]);
  expect(restored?.pageParams).toEqual(current.pageParams);
  expect(queryClient.getQueryState(queryKey)?.dataUpdatedAt).toBe(123);
  queryClient.clear();
});
