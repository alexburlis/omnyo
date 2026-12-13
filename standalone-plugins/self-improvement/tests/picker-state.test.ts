import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { canSend, transition, type Note, type PickerState } from "../picker-state";
import { destination, prepareBatch } from "../submission";
import { selectionSvg } from "../screenshot";

const sampleSelection = {
  tag: "button",
  role: "button",
  name: "Send",
  context: ["Thread"],
  hooks: ["[data-send-button]"],
  selector: "footer > button",
  label: "Send",
  text: "Send",
  rect: { x: 10, y: 20, width: 80, height: 32 },
  pathname: "/",
  threadId: null,
};

const sampleDraft: Note = {
  id: 1,
  comment: "Move this button",
  screenshot: { kind: "ready", url: "data:image/png;base64,SGk=" },
  element: new JSDOM("<button>Send</button>").window.document.body,
  snapshot: {
    version: 1,
    capturedAt: "2026-12-10T10:00:00.000Z",
    capturedAtMs: 1796896800000,
    truncated: false,
    selection: sampleSelection,
    meta: {
      url: { origin: "https://app.omnyo.link", pathname: "/", search: "", hash: "" },
      threadId: null,
      viewport: { width: 1440, height: 900, devicePixelRatio: 2, scrollX: 0, scrollY: 0 },
      document: {
        title: "Omnyo",
        visibilityState: "visible",
        htmlClasses: "",
        htmlDataAttributes: {},
        bodyClasses: "",
        activeElement: null,
      },
      performance: { nowMs: 100, domNodeCount: 10 },
    },
    element: {
      tag: "button",
      id: "",
      className: "",
      role: "button",
      accessibleName: "Send",
      attributes: {},
      inlineStyle: "",
      box: {
        rect: { x: 10, y: 20, width: 80, height: 32, top: 20, right: 90, bottom: 52, left: 10 },
        clientWidth: 80,
        clientHeight: 32,
        offsetWidth: 80,
        offsetHeight: 32,
        scrollWidth: 80,
        scrollHeight: 32,
        scrollTop: 0,
        scrollLeft: 0,
        isScrollableX: false,
        isScrollableY: false,
      },
      computedStyle: { display: "inline-flex" },
      text: "Send",
    },
    ancestors: [],
    subtree: { siblings: [], children: [], totalDescendants: 0, truncated: false },
    react: { components: [] },
    diagnostics: { scrollContainers: [], recentErrors: [], longTasks: [] },
  },
};

const start: PickerState = { kind: "idle", notes: [] };

const picking = transition(start, { type: "toggle" });

const editing = transition(picking, { type: "pick", note: sampleDraft });

const second: Note = { ...sampleDraft, id: 2, comment: "", screenshot: { kind: "capturing" } };

const batch = transition(transition(editing, { type: "next" }), { type: "pick", note: second });

test("pick, comment, switch, pause, resume and remove keep the right notes", () => {
  assert.equal(picking.kind, "picking");
  assert.equal(batch.kind, "editing");
  assert.equal(batch.notes.length, 2);
  assert.equal(canSend(batch.notes), false);
  const updated = transition(batch, { type: "comment", id: 2, text: "Less padding" });
  const paused = transition(updated, { type: "toggle" });
  assert.equal(paused.kind, "idle");

  const finished = transition(paused, {
    type: "capture",
    id: 2,
    result: { kind: "ready", url: "data:image/png;base64,QQ==" },
  });

  const resumed = transition(finished, { type: "toggle" });
  assert.equal(canSend(resumed.notes), true);
  const first = transition(resumed, { type: "edit", id: 1 });
  assert.equal(first.kind === "editing" && first.active, 1);
  const remaining = transition(first, { type: "remove", id: 1 });
  assert.equal(remaining.kind === "editing" && remaining.active, 2);
  assert.equal(remaining.notes[0].comment, "Less padding");
  assert.deepEqual(transition(remaining, { type: "remove", id: 2 }), picking);
});

test("late screenshot results cannot restore removed or excluded images", () => {
  const ready = { type: "capture", id: 2, result: { kind: "ready", url: "old" } } as const;
  const removed = transition(batch, { type: "remove", id: 2 });
  assert.deepEqual(transition(removed, ready), removed);
  const excluded = transition(batch, { type: "exclude", id: 2 });
  assert.deepEqual(transition(excluded, ready), excluded);
});

test("failed capture needs explicit exclusion, submission freezes edits and failure restores them", () => {
  const commented = transition(batch, { type: "comment", id: 2, text: "Fix this" });
  const failed = transition(commented, { type: "capture", id: 2, result: { kind: "failed" } });
  assert.equal(transition(failed, { type: "send" }), failed);
  const ready = transition(failed, { type: "exclude", id: 2 });
  const sending = transition(ready, { type: "send" });
  assert.equal(sending.kind, "sending");
  assert.equal(transition(sending, { type: "send" }), sending);
  assert.equal(transition(sending, { type: "toggle" }), sending);
  assert.equal(transition(sending, { type: "remove", id: 1 }), sending);
  assert.deepEqual(transition(sending, { type: "failed" }), ready);
  assert.deepEqual(transition(sending, { type: "sent" }), start);
});

const route = {
  config: {
    environmentId: "env1",
    providerId: "provider",
    model: "model",
    reasoningLevel: "medium" as const,
  },
  target: { id: "env1", projectId: "omnyo", path: "/omnyo", name: "Omnyo" },
};

test("only the saved, ready destination can receive the batch", () => {
  assert.equal(destination(null, [route.target]), null);
  assert.equal(destination(route.config, [{ ...route.target, id: "other" }]), null);
  assert.deepEqual(destination(route.config, [route.target]), route);
});

test("one request pairs comments, snapshots and uploaded PNGs in pick order", async () => {
  const uploads: string[] = [];
  let saves = 0;

  const request = await prepareBatch(
    [
      sampleDraft,
      { ...second, comment: "Shorten", screenshot: { kind: "excluded" } },
      { ...sampleDraft, id: 3, comment: "Align" },
    ],
    route,
    {
      save: async (snapshot) => ({ id: "snap_" + ++saves, capturedAt: snapshot.capturedAt }),
      upload: async ({ projectId, clientFile }) => {
        assert.equal(projectId, "omnyo");
        assert.equal(clientFile.type, "image/png");
        uploads.push(clientFile.name);
        assert.equal(await clientFile.text(), "Hi");

        return { type: "localImage", path: clientFile.name };
      },
    },
  );

  assert.equal(request.projectId, "omnyo");
  assert.equal(request.model, "model");
  assert.deepEqual(request.environment, { type: "reuse", environmentId: "env1" });
  assert.deepEqual(uploads, ["customizer-1.png", "customizer-3.png"]);
  assert.equal(saves, 3);

  const sent = request.input
    .map((part) => (part.type === "text" ? part.text : part.type === "localImage" ? part.path : ""))
    .join("");

  assert.match(
    sent,
    /1\. Move this button.*2\. Shorten.*3\. Align.*snap_1.*customizer-1.png.*snap_2.*snap_3.*customizer-3.png/s,
  );
  assert.doesNotMatch(sent, /SGk=|computedStyle/);
});

test("a failed upload prevents partial submission", async () => {
  await assert.rejects(
    prepareBatch([sampleDraft], route, {
      save: async (s) => ({ id: "snap_1", capturedAt: s.capturedAt }),
      upload: async () => {
        throw new Error("offline");
      },
    }),
    /offline/,
  );
});

test("the image source freezes visible content without fields, private markup or unrelated UI", () => {
  const doc = new JSDOM(`<body>outside<section>Preview<button title="hidden-title">Save</button>
    <textarea>secret draft</textarea><input value="password"><div contenteditable>secret text</div>
    <div data-private>private data</div><div data-self-improvement>comments</div>
    <img src="https://invalid.example/private"><span style="display:none">hidden words</span>
    <svg viewBox="0 0 12 12"><path d="M0 0h1"/></svg>
  </section></body>`).window.document;

  const section = doc.querySelector("section");
  assert(section);
  section.getBoundingClientRect = () => new doc.defaultView!.DOMRect(0, 0, 200, 40);
  const svg = selectionSvg(section);
  section.textContent = "Changed";
  assert.match(svg, /Preview/);
  assert.match(svg, /Save/);
  assert.match(svg, /M0 0h1/);
  assert.doesNotMatch(
    svg,
    /private|secret|outside|hidden-title|hidden words|password|comments|Changed/,
  );
  const editable = doc.createElement("textarea");
  assert.throws(() => selectionSvg(editable), /Private/);
});
