import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  blurDialogFocus,
  draftSessionAfterClose,
  idlePickerState,
  initialPickerState,
  isInstantDialogClose,
  shouldPreventCloseAutoFocus,
  shouldUnmountDialog,
  type Draft,
  type PickerState,
} from "../picker-state";

const sampleDraft: Draft = {
  kind: "draft",
  pick: 1,
  session: "session-1",
  element: new JSDOM("<button>Send</button>").window.document.body,
  selection: {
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
  },
};

test("idle states distinguish normal dismiss from instant send close", () => {
  const initial: PickerState = initialPickerState();
  assert.deepEqual(initial, { kind: "idle", instantClose: false });
  assert.equal(isInstantDialogClose(initial), false);
  assert.equal(shouldPreventCloseAutoFocus(initial), false);
  assert.equal(shouldUnmountDialog(null, isInstantDialogClose(initial)), false);

  const dismissed = idlePickerState();
  assert.deepEqual(dismissed, { kind: "idle", instantClose: false });
  assert.equal(isInstantDialogClose(dismissed), false);
  assert.equal(shouldPreventCloseAutoFocus(dismissed), false);
  assert.equal(shouldUnmountDialog(null, isInstantDialogClose(dismissed)), false);

  const sent = idlePickerState(true);
  assert.deepEqual(sent, { kind: "idle", instantClose: true });
  assert.equal(isInstantDialogClose(sent), true);
  assert.equal(shouldPreventCloseAutoFocus(sent), true);
  assert.equal(shouldUnmountDialog(null, isInstantDialogClose(sent)), true);
  assert.equal(shouldUnmountDialog(sampleDraft, true), false);
});

test("draft state never unmounts or prevents close autofocus", () => {
  assert.equal(isInstantDialogClose(sampleDraft), false);
  assert.equal(shouldPreventCloseAutoFocus(sampleDraft), false);
  assert.equal(shouldUnmountDialog(sampleDraft, isInstantDialogClose(sampleDraft)), false);
});

test("blurDialogFocus only blurs elements inside the customizer dialog", () => {
  const dom = new JSDOM(
    '<!doctype html><body><button id="outside">Outside</button><div data-self-improvement-dialog=""><textarea id="inside"></textarea></div></body>',
  );

  const { document } = dom.window;

  const inside = document.getElementById("inside");
  const outside = document.getElementById("outside");

  assert(inside instanceof dom.window.HTMLElement);
  assert(outside instanceof dom.window.HTMLElement);

  inside.focus();
  assert.equal(document.activeElement, inside);
  blurDialogFocus(document);
  assert.notEqual(document.activeElement, inside);

  outside.focus();
  assert.equal(document.activeElement, outside);
  blurDialogFocus(document);
  assert.equal(document.activeElement, outside);
});

test("dismissing keeps the draft session; sending starts a new one", () => {
  const create = () => "session-2";
  assert.equal(draftSessionAfterClose("session-1", "dismiss", create), "session-1");
  assert.equal(draftSessionAfterClose("session-1", "send", create), "session-2");
});
