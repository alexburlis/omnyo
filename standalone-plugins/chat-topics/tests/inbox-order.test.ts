import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  INBOX_SECTION_KEYS,
  applySyncedInboxSections,
  defaultInboxSectionFolded,
  inboxSectionFolded,
  isDefaultSections,
  moveInboxGroup,
  moveSection,
  normalizeHidden,
  normalizeInboxSectionsPayload,
  normalizeOrder,
  readCurrentInboxSections,
  resetInboxSections,
  setInboxSectionsPersister,
  setInboxShowEmpty,
  stepSection,
} from "../lib/inbox-order.ts";

describe("inbox section order", () => {
  it("starts from the default order", () => {
    assert.deepEqual(normalizeOrder([]), [
      "need",
      "failed",
      "run",
      "finished",
      "ready",
      "waiting",
      "shelf",
    ]);
  });

  it("preserves a saved order matching the previous default", () => {
    const saved = ["need", "failed", "finished", "ready", "run", "waiting", "shelf"];

    assert.deepEqual(normalizeOrder(saved), saved);
  });

  it("keeps a saved order, drops unknown and duplicate keys, and appends new sections", () => {
    assert.deepEqual(normalizeOrder(["run", "ready", "gone", "run", "need"]), [
      "run",
      "ready",
      "need",
      "failed",
      "finished",
      "waiting",
      "shelf",
    ]);
  });

  it("drops Ready to archive below Running", () => {
    assert.deepEqual(moveSection(INBOX_SECTION_KEYS, "ready", "run", "after"), [
      "need",
      "failed",
      "finished",
      "run",
      "ready",
      "waiting",
      "shelf",
    ]);
  });

  it("moves a section above another, including to the top", () => {
    assert.deepEqual(moveSection(INBOX_SECTION_KEYS, "shelf", "need", "before"), [
      "shelf",
      "need",
      "failed",
      "finished",
      "ready",
      "run",
      "waiting",
    ]);
  });

  it("leaves the order unchanged when dropped on itself", () => {
    assert.deepEqual(moveSection(INBOX_SECTION_KEYS, "run", "run", "before"), [
      ...INBOX_SECTION_KEYS,
    ]);
  });

  it("steps a section one place and stops at either end", () => {
    assert.deepEqual(stepSection(INBOX_SECTION_KEYS, "run", -1), [
      "need",
      "failed",
      "finished",
      "run",
      "ready",
      "waiting",
      "shelf",
    ]);
    assert.deepEqual(stepSection(INBOX_SECTION_KEYS, "need", -1), [...INBOX_SECTION_KEYS]);
    assert.deepEqual(stepSection(INBOX_SECTION_KEYS, "shelf", 1), [...INBOX_SECTION_KEYS]);
  });
});

describe("inbox section visibility", () => {
  it("never hides Needs you and ignores unknown keys", () => {
    assert.deepEqual([...normalizeHidden(["need", "ready", "gone"])], ["ready"]);
  });

  it("treats only the original layout as the default", () => {
    const defaults = { order: normalizeOrder([]), hidden: new Set<never>(), showEmpty: false };

    assert.equal(isDefaultSections(defaults), true);
    assert.equal(isDefaultSections({ ...defaults, order: INBOX_SECTION_KEYS }), false);
    assert.equal(isDefaultSections({ ...defaults, showEmpty: true }), false);
    assert.equal(isDefaultSections({ ...defaults, hidden: new Set(["shelf"] as const) }), false);
  });
});

describe("inbox section storage", () => {
  it("stores only the choice the owner changed, so later defaults still apply", () => {
    const stored = new Map<string, string>();

    Object.assign(globalThis, {
      window: {
        localStorage: {
          getItem: (key: string) => stored.get(key) ?? null,
          setItem: (key: string, value: string) => stored.set(key, value),
          removeItem: (key: string) => stored.delete(key),
        },
      },
    });

    try {
      moveInboxGroup("run", "open", "after");
      assert.deepEqual(readCurrentInboxSections().order, INBOX_SECTION_KEYS);
      applySyncedInboxSections({ order: INBOX_SECTION_KEYS, hidden: [], showEmpty: false });
      assert.equal(stored.get("chat-topics:inbox-order"), JSON.stringify(INBOX_SECTION_KEYS));
      assert.deepEqual([...stored.keys()], ["chat-topics:inbox-order"]);

      setInboxShowEmpty(true);
      assert.equal(stored.get("chat-topics:inbox-empty-sections"), "true");

      resetInboxSections();
      assert.deepEqual([...stored.keys()], []);
      assert.deepEqual(readCurrentInboxSections().order, normalizeOrder([]));
    } finally {
      Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("normalizes and applies synced inbox sections without echoing to the persister", () => {
    const stored = new Map<string, string>();
    const persisted: string[][] = [];

    Object.assign(globalThis, {
      window: {
        localStorage: {
          getItem: (key: string) => stored.get(key) ?? null,
          setItem: (key: string, value: string) => stored.set(key, value),
          removeItem: (key: string) => stored.delete(key),
        },
      },
    });

    setInboxSectionsPersister((next) => {
      persisted.push([...next.order]);
    });

    try {
      const normalized = normalizeInboxSectionsPayload({
        order: ["run", "need"],
        hidden: ["need", "shelf", "ready"],
        showEmpty: true,
      });

      assert.deepEqual(normalized.hidden, ["ready", "shelf"]);

      applySyncedInboxSections({
        order: ["run", "need"],
        hidden: ["shelf", "ready"],
        showEmpty: true,
      });

      assert.equal(persisted.length, 0);
      assert.deepEqual(readCurrentInboxSections().order.slice(0, 2), ["run", "need"]);
      assert.equal(readCurrentInboxSections().showEmpty, true);
      assert.equal(readCurrentInboxSections().hidden.has("need"), false);
      assert.equal(readCurrentInboxSections().hidden.has("shelf"), true);

      moveInboxGroup("shelf", "run", "before");
      assert.equal(persisted.length, 1);

      resetInboxSections();
    } finally {
      setInboxSectionsPersister(null);
      Reflect.deleteProperty(globalThis, "window");
    }
  });
});

describe("inbox section folds", () => {
  it("folds Waiting and the Shelf by default", () => {
    assert.deepEqual(
      INBOX_SECTION_KEYS.map((key) => [key, defaultInboxSectionFolded(key)]),
      [
        ["need", false],
        ["failed", false],
        ["finished", false],
        ["ready", false],
        ["run", false],
        ["waiting", true],
        ["shelf", true],
      ],
    );
  });

  it("keeps stored open and closed choices, including Waiting and Shelf keys", () => {
    const stored = {
      "section:inbox:need": true,
      "section:inbox:finished": false,
      "section:inbox:waiting": false,
      "section:inbox:shelved": false,
    };

    assert.equal(inboxSectionFolded(stored, "need"), true);
    assert.equal(inboxSectionFolded(stored, "finished"), false);
    assert.equal(inboxSectionFolded(stored, "shelf"), false);
    assert.equal(inboxSectionFolded(stored, "waiting"), false);
    assert.equal(inboxSectionFolded(stored, "run"), false);
  });

  it("preserves an owner's full stored order even when it differs from the new default", () => {
    const stored = ["shelf", "waiting", "ready", "finished", "run", "failed", "need"];
    assert.deepEqual(normalizeOrder(stored), stored);
  });
});
