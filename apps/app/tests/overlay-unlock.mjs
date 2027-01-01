import { checkLocalAuthRequired } from "../src/lib/local-auth-prompt";
import {
  assertClipDetected,
  assertReachable,
  assertHitAtPoint,
  nextFrame,
  settle,
} from "./overlay-interactions.mjs";

const gate = () =>
  document.querySelector("[data-local-unlock]")?.closest('[role="dialog"]');

export async function checkUnlock(compact) {
  if (!compact) {
    if (gate()) throw new Error("Unlock was already open");
    await checkLocalAuthRequired(
      Response.json({ code: "local_auth_required" }, { status: 401 }),
    );
  }

  const ready = () =>
    gate()?.hasAttribute("data-persistent-drawer-content") === compact;

  for (let i = 0; i < 80 && !ready(); i++) await nextFrame();
  await settle();
  const panel = gate();

  if (
    !ready() ||
    !panel.textContent.includes("Open Omnyo") ||
    !panel.contains(document.activeElement)
  )
    throw new Error(
      "Missing focused unlock " + (compact ? "drawer" : "dialog"),
    );

  if (!panel.querySelector('input[type="password"]')) {
    Array.from(panel.querySelectorAll("button"))
      .find((el) => el.textContent === "Advanced")
      ?.click();
    await settle();
  }

  const first = panel.querySelector("button");
  const field = panel.querySelector('input[type="password"]');
  const submit = panel.querySelector('button[type="submit"]');

  function checkGate(event) {
    if (gate() !== panel)
      throw new Error("Mandatory unlock dismissed on " + event);

    if (!panel.contains(document.activeElement))
      throw new Error("Mandatory unlock lost focus on " + event);
  }

  field.focus();
  field.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await settle();

  checkGate("Escape");

  const backdrop = assertHitAtPoint(
    panel.parentElement,
    2,
    2,
    "Missing unlock backdrop",
    (hit) =>
      hit?.matches("[data-omnyo-portaled-overlay]") && !panel.contains(hit),
  );

  backdrop.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      pointerType: "mouse",
    }),
  );
  backdrop.click();
  await settle();

  checkGate("backdrop click");

  submit.focus();

  for (const shiftKey of [false, true]) {
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      code: "Tab",
      shiftKey,
      bubbles: true,
      cancelable: true,
    });

    document.activeElement.dispatchEvent(event);
    checkGate(shiftKey ? "Shift+Tab" : "Tab");

    if (
      !event.defaultPrevented ||
      document.activeElement !== (shiftKey ? submit : first)
    )
      throw new Error(
        "Unlock did not wrap " + (shiftKey ? "Shift+Tab" : "Tab"),
      );
  }

  submit.scrollIntoView({ block: "nearest", behavior: "instant" });
  await nextFrame();
  assertReachable(submit);
  submit.click();
  await settle();
  const alert = panel.querySelector('[role="alert"]');

  if (
    alert?.textContent !== "Enter the local access token." ||
    field.getAttribute("aria-describedby") !== alert.id
  )
    throw new Error("Missing unlock error");

  assertClipDetected(panel);

  for (const element of [field, alert, submit]) {
    element.scrollIntoView({ block: "nearest", behavior: "instant" });
    await nextFrame();
    assertReachable(element);
    const sample = window.inspectGeometry(panel);

    if (
      !sample.panels ||
      !sample.texts ||
      sample.actions < 2 ||
      sample.issues.length
    )
      throw new Error("Invalid unlock geometry " + JSON.stringify(sample));
  }

  return window.inspectGeometry(panel);
}
