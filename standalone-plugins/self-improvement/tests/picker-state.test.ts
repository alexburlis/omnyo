import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExperimentalImageComposerDraft } from "@omnyo/plugin-sdk/app";
import { JSDOM } from "jsdom";
import {
  editorImages,
  canSend,
  reviewAction,
  transition,
  type Note,
  type PickerState,
} from "../picker-state";
import { destination, prepareBatch } from "../submission";
import { serializeDraft } from "../draft";
import { selectionSvg } from "../screenshot";
import {
  blockingModalOwnsInput,
  foregroundOwnsInput,
  hasActiveChildLayer,
} from "../overlay-ownership";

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
  pasted: [],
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

function editComment(id: number, text: string): Parameters<typeof transition>[1] {
  return { type: "draft", id, update: (v) => ({ ...v, text, mentions: [] }) };
}

test("pick, comment, switch, pause, resume and remove keep the right notes", () => {
  assert.equal(picking.kind, "picking");
  assert.equal(batch.kind, "editing");
  assert.equal(batch.notes.length, 2);
  assert.equal(canSend(batch.notes), false);
  const updated = transition(batch, editComment(2, "Less padding"));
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

test("cancel-pick returns to the previous note or closes when empty, and clear resets notes", () => {
  const first = transition(batch, { type: "edit", id: 1 });
  const pickAnother = transition(first, { type: "next" });
  assert.deepEqual(pickAnother, { kind: "picking", notes: batch.notes, returnTo: 1 });
  const cancelled = transition(pickAnother, { type: "cancel-pick" });
  assert.equal(cancelled.kind === "editing" && cancelled.active, 1);
  assert.deepEqual(transition(picking, { type: "cancel-pick" }), start);
  assert.deepEqual(transition(batch, { type: "clear" }), picking);
  assert.deepEqual(transition(transition(batch, { type: "toggle" }), { type: "clear" }), start);
});

test("late screenshot results cannot restore removed or excluded images", () => {
  const ready = { type: "capture", id: 2, result: { kind: "ready", url: "old" } } as const;
  const removed = transition(batch, { type: "remove", id: 2 });
  assert.deepEqual(transition(removed, ready), removed);
  const excluded = transition(batch, { type: "exclude", id: 2 });
  assert.deepEqual(transition(excluded, ready), excluded);
});

test("failed capture is non-blocking, submission freezes edits and failure restores them", () => {
  const commented = transition(batch, editComment(2, "Fix this"));
  const failed = transition(commented, { type: "capture", id: 2, result: { kind: "failed" } });
  assert.equal(canSend(failed.notes), true);
  const sending = transition(failed, { type: "send" });
  assert.equal(sending.kind, "sending");
  assert.equal(transition(sending, { type: "send" }), sending);
  assert.equal(transition(sending, { type: "toggle" }), sending);
  assert.equal(transition(sending, { type: "remove", id: 1 }), sending);
  assert.equal(transition(sending, { type: "clear" }), sending);
  assert.deepEqual(transition(sending, { type: "failed" }), failed);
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
  assert.equal(destination({ ...route.config, model: "" }, [route.target]), null);
  assert.equal(destination({ ...route.config, environmentId: "" }, [route.target]), null);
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
    /screenshot #1/,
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
  const editable = doc.createElement("div");
  editable.setAttribute("contenteditable", "");
  assert.throws(() => selectionSvg(editable), /Private/);
});

test("a picked text field shows its box and placeholder but never its value", () => {
  const doc = new JSDOM(`<body><input id="empty" placeholder="Type an answer">
    <input id="filled" placeholder="Type an answer" value="typed secret">
    <div data-private><input id="private" placeholder="Private hint"></div></body>`).window
    .document;

  const svg = (id: string) => {
    const element = doc.getElementById(id);
    assert(element);
    element.getBoundingClientRect = () => new doc.defaultView!.DOMRect(0, 0, 200, 26);

    return selectionSvg(element);
  };

  assert.match(svg("empty"), /Type an answer/);
  assert.doesNotMatch(svg("filled"), /secret|Type an answer/);
  assert.throws(() => svg("private"), /Private/);
});

test("pasted screenshots join the change and can be removed without blocking on failed capture", async () => {
  const image = {
    type: "localImage" as const,
    path: "draft-image:9",
    name: "shot.webp",
    source: new File(["Hi"], "shot.webp", { type: "image/webp" }),
  };

  const commented = transition(batch, editComment(2, "Fix this"));
  const failed = transition(commented, { type: "capture", id: 2, result: { kind: "failed" } });
  assert.equal(canSend(failed.notes), true);

  const paste = (id: number) => ({
    type: "draft" as const,
    id,
    update: (draft: ExperimentalImageComposerDraft) => ({
      ...draft,
      images: [...draft.images, image],
    }),
  });

  const pasted = transition(failed, paste(2));
  assert.equal(canSend(pasted.notes), true);

  const removed = transition(pasted, {
    type: "draft",
    id: 2,
    update: (draft) => ({ ...draft, images: [] }),
  });

  assert.equal(canSend(removed.notes), true);
  assert.deepEqual(transition(failed, paste(99)), failed);

  const request = await prepareBatch(
    [{ ...sampleDraft, pasted: [image] }, pasted.notes[1]],
    route,
    {
      save: async ({ capturedAt }) => ({ id: "snap", capturedAt }),
      upload: async ({ clientFile }) => ({
        type: "localImage",
        path: `${clientFile.name}:${clientFile.type}`,
      }),
    },
  );

  assert.deepEqual(
    request.input.flatMap((part) => (part.type === "localImage" ? [part.path] : [])),
    ["customizer-1.png:image/png", "shot.webp:image/webp", "shot.webp:image/webp"],
  );
});

test("multi-element batches allow reference notes without comments and only fail if all are blank", async () => {
  const notes: Note[] = Array.from({ length: 22 }, (_, index) => ({
    ...sampleDraft,
    id: 100 + index * 2,
    comment: index === 12 ? "   " : `Change ${index + 1}`,
    screenshot: index === 20 ? { kind: "failed" } : sampleDraft.screenshot,
  }));

  const review: PickerState = { kind: "editing", notes, active: notes[21].id };
  assert.deepEqual(reviewAction(review.notes), { kind: "send" });
  const sending = transition(review, { type: "send" });
  assert.equal(sending.kind, "sending");
  assert.equal(sending.notes.length, notes.length);

  const request = await prepareBatch(sending.notes, route, {
    save: async ({ capturedAt }) => ({ id: "snap", capturedAt }),
    upload: async ({ clientFile }) => ({ type: "localImage", path: clientFile.name }),
  });

  assert.equal(request.input.filter((part) => part.type === "localImage").length, 21);
  const first = request.input[0];
  assert(first?.type === "text");
  assert.equal(first.text.split("\n")[12], "13. (Referenced element — see UI context 13)");

  const allBlank = notes.map((note) => ({ ...note, comment: "  " }));
  assert.deepEqual(reviewAction(allBlank), { kind: "comment", number: 1, id: allBlank[0].id });
});

test("capture and pending comment actions track row numbers after removal", () => {
  const waiting = transition(batch, editComment(2, "Align"));
  assert.deepEqual(reviewAction(waiting.notes), { kind: "capturing", number: 2, id: 2 });
  const remaining = transition(waiting, { type: "remove", id: 1 });
  assert.deepEqual(reviewAction(remaining.notes), { kind: "capturing", number: 1, id: 2 });
  assert.deepEqual(reviewAction([]), { kind: "empty" });
});

test("draft export preserves unsent comments, click snapshots and screenshot states without live elements", async () => {
  const review = transition(batch, { type: "capture", id: 2, result: { kind: "failed" } });
  const draft = JSON.parse(await serializeDraft(review, route.config));
  assert.deepEqual(draft, {
    version: 1,
    kind: "editing",
    active: 2,
    config: route.config,
    notes: [
      {
        id: 1,
        comment: sampleDraft.comment,
        snapshot: sampleDraft.snapshot,
        screenshot: sampleDraft.screenshot,
        pasted: [],
      },
      {
        id: 2,
        comment: "",
        snapshot: second.snapshot,
        screenshot: { kind: "failed" },
        pasted: [],
      },
    ],
  });
  assert.equal(transition(review, { type: "send" }).kind, "sending");
});

test("blocking modals suppress picking while non-modal popovers stay inspectable", () => {
  const { document } = new JSDOM(`
    <div id="popover" role="dialog" data-omnyo-portaled-overlay data-state="open"></div>
    <div id="modal" aria-modal="true" data-state="closed"></div>
  `).window;

  assert.equal(blockingModalOwnsInput(document), false);
  assert.equal(foregroundOwnsInput(document), true);
  document.getElementById("modal")!.setAttribute("data-state", "open");
  assert.equal(blockingModalOwnsInput(document), true);
});

test("a failed batch drains in-flight work and identifies the broken screenshot", async () => {
  let active = 0;
  let peak = 0;
  let started = 0;
  const notes = Array.from({ length: 22 }, (_, i) => ({ ...sampleDraft, id: i + 1 }));
  await assert.rejects(
    prepareBatch(notes, route, {
      save: async (snapshot) => {
        active++;
        peak = Math.max(peak, active);
        started++;
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;

        return { id: "snap", capturedAt: snapshot.capturedAt };
      },
      upload: async ({ clientFile }) => {
        if (clientFile.name === "customizer-2.png") throw new Error("offline");

        return { type: "localImage", path: clientFile.name };
      },
    }),
    /screenshot #2/,
  );
  assert.equal(active, 0);
  assert(peak > 1 && peak <= 4);
  assert(started < notes.length);
});

test("yields picking to connected foreground dialogs until they retire", () => {
  const { document } = new JSDOM(`
    <div data-self-improvement role="dialog" data-omnyo-portaled-overlay></div>
    <div inert><div role="alertdialog"></div></div>
    <div id="peer" role="dialog" data-omnyo-portaled-overlay data-state="closed"></div>
  `).window;

  assert.equal(foregroundOwnsInput(document), false);
  const peer = document.getElementById("peer")!;
  peer.setAttribute("data-state", "open");
  assert.equal(foregroundOwnsInput(document), true);
  peer.setAttribute("data-omnyo-retention-hidden", "");
  assert.equal(foregroundOwnsInput(document), false);
});

test("an inline image stays in the right note, binds to its upload and uses this batch’s picker", async () => {
  const shot = editorImages(sampleDraft)[0];

  const image = {
    type: "localImage" as const,
    name: "after.png",
    path: "draft-image:1",
    alias: "Img1",
    source: new File(["after"], "after.png", { type: "image/png" }),
  };

  const draft = transition(editing, {
    type: "draft",
    id: 1,
    update: () => ({
      text: "[Img1]",
      mentions: [
        { start: 0, end: 6, resource: { kind: "attachment", label: "Img1", path: image.path } },
      ],
      images: [image],
    }),
  });

  assert.equal(draft.notes[0].screenshot.kind, "excluded");
  assert.equal(canSend(draft.notes), false);

  const restored = transition(draft, {
    type: "draft",
    id: 1,
    update: (v) => ({ ...v, text: "[Img1] like this", images: [...v.images, shot] }),
  });

  const resumed = transition(transition(restored, { type: "toggle" }), { type: "toggle" });
  assert.equal(resumed.notes[0].screenshot.kind, "ready");

  const config = {
    ...route.config,
    providerId: "chosen",
    model: "chosen-model",
    reasoningLevel: "extended",
    serviceTier: "default",
  };

  const request = await prepareBatch(
    resumed.notes,
    { ...route, config },
    {
      save: async ({ capturedAt }) => ({ id: "snap", capturedAt }),
      upload: async ({ clientFile }) => ({ type: "localImage", path: "stored/" + clientFile.name }),
    },
  );

  assert.equal(request.providerId, config.providerId);
  assert.equal(request.model, config.model);
  assert.equal(request.reasoningLevel, config.reasoningLevel);
  assert.equal(request.serviceTier, config.serviceTier);
  assert.deepEqual(request.input.slice(0, 2), [
    {
      type: "text",
      text: "1. [Img1]",
      mentions: [
        {
          start: 3,
          end: 9,
          resource: { kind: "attachment", path: "stored/after.png", label: "Img1" },
        },
      ],
    },
    { type: "localImage", path: "stored/after.png" },
  ]);
  assert.equal(request.input.filter((item) => item.type === "localImage").length, 2);
  assert.doesNotMatch(JSON.stringify(request), /draft-image:|data:image/);
});

test("only an open child layer interrupts picking and Escape", () => {
  const { document } = new JSDOM(`
    <div class="self-improvement-picker"></div>
    <div data-omnyo-portaled-overlay data-state="closed" inert></div>
    <div data-omnyo-portaled-overlay role="tooltip"></div>
    <div data-radix-popper-content-wrapper><div id="menu" data-omnyo-portaled-overlay role="menu"></div></div>
  `).window;

  assert.equal(hasActiveChildLayer(document), true);
  document.getElementById("menu")!.setAttribute("data-state", "closed");
  assert.equal(hasActiveChildLayer(document), false);
});
