# Toasts

A message box that a plugin floats over its own view, with its own state, its own Undo or Retry button and its own dismiss X, moves to the host toaster. Target: `toast` from `sonner` in a plugin, which the host swaps for its recording toaster, and `appToast` in the app ([App parts → Toasts](../app-parts.md#toasts)).

The host toaster already places every toast (bottom right on a desktop, top centre on a phone, at `APP_OVERLAY_LAYER.toast`), times it out, stacks it with the others, lets it be swiped away, follows Reduce Motion, and records it in the notification centre ([`plugin-toast-recording.ts`](../../../apps/app/src/lib/notifications/plugin-toast-recording.ts)). A hand-built box does none of that: it sits inside the plugin's view at a z-index the plugin picked, stays until someone closes it, and is gone from the record once closed. [`DESIGN.md`](../../../DESIGN.md#motion) (the Toasts row, line 151) keeps toasts for "Errors, background results and Undo hints"; [Success toasts](success-toasts.md) moves the routine successes out of them.

## Spot it

The rules in [Inventory](#inventory) find the element by its `-toast` class and the CSS block that places it. Variant C has no such class and is listed by hand.

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Plugin CSS toast | A `div` with `role="status"` (or `role="alert"` for a failure) and a plugin class that floats it over the view: `position: absolute` or `fixed`, a 1 px border, a radius, a shadow, a z-index. It holds the message, an Undo or Retry `button`, and a dismiss X; a `useState` holds the message until the X clears it. | Skill Discovery `.sd-toast` ([`library-page.tsx:2299`](../../../standalone-plugins/skill-discovery/library-page.tsx), [`app.css:1105`](../../../standalone-plugins/skill-discovery/app.css): absolute, 11 px from the right and 9 px from the bottom of the library page, 8 px radius, `--shadow-sm`, `z-index: 3`). Canvas `.cnv-overlay-toast` ([`project-entry-points.tsx:529`](../../../standalone-plugins/canvas/components/project-entry-points.tsx), [`app.css:573`](../../../standalone-plugins/canvas/app.css) and the same block again at `:609`: fixed bottom centre, `z-index: 1000`) |
| B. Board status stack | A plugin column of toast pills pinned to one edge of a board, each one shown while a piece of state is set | Canvas `.cnv-project-toasts` ([`project.tsx:2405`](../../../standalone-plugins/canvas/components/project.tsx), [`project.css:410`](../../../standalone-plugins/canvas/project.css)): top centre of the project board, `z-index: 8`, five `.cnv-project-toast` pills (999 px radius, `--shadow-md`). See [Open questions](#open-questions). |
| C. Failure kept in a floating status bar | A plugin's own bar fixed over the window that shows a task's progress and, once the task fails, swaps to the error (`role="alert"`) with a Dismiss button and stays until it is pressed | Voice Mode's call bar in its `error` phase ([`plugins/voice-mode/app.tsx:202`](../../../plugins/voice-mode/app.tsx), `fixed bottom-6 left-1/2 z-50 … shadow-lg`): "Voice Mode timed out while connecting.", "Microphone access requires HTTPS or localhost.", a dropped call, or "Open Omnyo over HTTPS or localhost to use Voice Mode." (`:146`). Listed by hand. The same bar while connecting or live stays ([Leave alone](#leave-alone)). |

Variant A, `standalone-plugins/skill-discovery/library-page.tsx:2298`. The message comes from `setNotice` in four places: "Library updated." with an Undo after a link edit (`:1192`), and "Library updated." without one after any other edit, "Added to chat draft." (`:1132`), "Use the native composer to add more to this draft." (`:1125`) and "Skill deleted." (`:2083`):

```tsx
{notice && (
  <div className="sd-toast" role="status">
    {notice.message}
    {notice.undo && (
      <button
        type="button"
        className="sd-link-button"
        disabled={busy}
        onClick={() => {
          if (notice.undo) void apply(notice.undo);
        }}
      >
        Undo
      </button>
    )}
    <button
      type="button"
      className="sd-icon-button"
      aria-label="Dismiss notice"
      onClick={() => setNotice(null)}
    >
      <Icon name="X" aria-hidden="true" />
    </button>
  </div>
)}
```

```css
/* standalone-plugins/skill-discovery/app.css:1105 */
.sd-toast {
  position: absolute;
  z-index: 3;
  right: 11px;
  bottom: 9px;
  display: flex;
  align-items: center;
  gap: 7px;
  max-width: calc(100% - 22px);
  padding: 3px 5px 3px 10px;
  border: 1px solid var(--sd-line);
  border-radius: 8px;
  background: var(--sd-canvas);
  box-shadow: var(--shadow-sm);
}
```

Variant A, Canvas: `project-entry-points.tsx:529` shows "Board added to the project canvas." with Undo (which opens the Move back dialog, `ReturnBoard`), or a failure to open a canvas view with Retry, and always a Dismiss button, each a `.cnv-button`.

Variant B, `standalone-plugins/canvas/components/project.tsx:2405`: two waits with a spinning glyph ("Opening {view}…", "Finding the linked module…"), a load failure with Reload and an X (`data-tone="destructive"`, `role="alert"`), "Board added to the project canvas." with "Move back…" and an X, and, while zoomed out past 0.12 with more than 64 sections, "Showing 64 of N sections. Zoom in or open Contents for the rest." with an X.

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `standalone-plugins/*` and `plugins/*` | `import { toast } from "sonner";` ([`plugin-sdk/src/app.ts:43`](../../../packages/plugin-sdk/src/app.ts)). At run time the host hands the plugin its own `toast`, wrapped to record each call ([`plugin-frontend.ts:316`](../../../apps/app/src/lib/plugin-frontend.ts)); the package needs `sonner` in `devDependencies` only for its types. Skill Discovery has it (`package.json:68`). Canvas does not: add `"sonner": "^1.7.4"` to its `devDependencies`, as Workspace GitHub has it, and run `node scripts/build-queue.mjs --label toasts -- pnpm install` in its own commit. |
| `apps/app` | `import { appToast } from "@/components/ui/app-toast";` with `undo: () => …` for an Undo ([App parts → Toasts](../app-parts.md#toasts)). No app site is in this family today. |

### What each part becomes

| Hand-built | Host toast |
| --- | --- |
| `useState` holding the message, and the `{notice && <div …>}` element | Delete both. Call `toast(…)` where the code called `setNotice(…)`. |
| A message with an Undo | `toast(message, { action: { label: "Undo", onClick: () => … } })` |
| A failure with Retry or Reload | `toast.error(message, { action: { label: "Retry", onClick: () => … } })` |
| A message with no button that only confirms what the screen already shows ("Library updated." after an edit, "Skill deleted.") | No toast. Follow [Success toasts](success-toasts.md) (variant B: the screen is the confirmation). |
| A message that explains something the screen does not ("Use the native composer to add more to this draft.") | `toast(message)` |
| The dismiss X (`aria-label="Dismiss notice"`) | Delete it. The host toast closes itself after 4 s and can be swiped away. |
| `disabled={busy}` on Undo | Drop it. A Sonner action cannot be disabled; make the handler ignore a press while busy (Skill Discovery's `apply` already returns while `applyInFlight.current` is set, `library-page.tsx:1136`). |
| A second call while one is showing | Pass the same `id` (`toast(message, { id: "skill-library-notice", … })`) so the new message replaces the old one, as the single `notice` state did. |
| `role="status"` or `role="alert"` | Drop. Sonner's toaster is a live region. |
| The plugin CSS block (`.sd-toast`, `.cnv-overlay-toast`) | Delete it, with any `-text` or `-actions` child blocks. |
| The Undo, Retry and Dismiss `button`s inside the box | Delete them with the box. [Buttons](buttons.md), [Icon buttons](icon-buttons.md) and [Link buttons](link-buttons.md) also count them (`.cnv-button`, `.sd-icon-button`, `.sd-link-button`): move the toast first or in the same change; those pages say so for each button. Canvas's board stack is the exception: its `.cnv-project-toast-action` buttons stay with the stack (see [Open questions](#open-questions)) and move under Buttons. |

### A. Plugin CSS toast → `toast` from `sonner`

```tsx
// Before: standalone-plugins/skill-discovery/library-page.tsx:1192, inside apply()
setNotice({ message: "Library updated.", undo });

// After
import { toast } from "sonner";

const NOTICE_TOAST_ID = "skill-library-notice";

if (undo)
  toast("Library updated.", {
    id: NOTICE_TOAST_ID,
    action: { label: "Undo", onClick: () => void apply(undo) },
  });
```

```tsx
// Before: standalone-plugins/skill-discovery/library-page.tsx:1125
setNotice({ message: "Use the native composer to add more to this draft." });

// After
toast("Use the native composer to add more to this draft.", { id: NOTICE_TOAST_ID });
```

Then delete the `notice` state (`:858`), the `Toast` type (`:113`), the element at `:2298` and `.sd-toast` in `app.css:1105`. "Added to chat draft." (`:1132`) and "Skill deleted." (`:2083`) confirm what is now on screen (the draft row, the row that left the list): delete them as [Success toasts](success-toasts.md) variant B says, or keep them as `toast(message, { id: NOTICE_TOAST_ID })` if the draft is out of view at that width.

For Canvas (`project-entry-points.tsx:529`), the box shows `visibleError` (an `overlay.error` set at `:396`, `:446` or `:464`, or a row-marks failure) or the `adopted` overlay. Raise the toast from an effect on those two, and return only `ReturnBoard` or `null` from the component. The effect is a hook, so it goes with the component's other effects, after `resolveView` (`:427`) and above the first early return (`if (overlay.kind === "returning")`, `:508`); where the element was (`:524` to `:571`), the component now ends with `return null;`:

```tsx
// After: standalone-plugins/canvas/components/project-entry-points.tsx, after the click effect (:506), before :508
const OVERLAY_TOAST_ID = "canvas-overlay";

useEffect(() => {
  // What the Dismiss button did (:562)
  const dismiss = () => {
    setOverlay({ kind: "idle", error: null });

    if (rowMarkError !== null) setDismissedRowMarkError(rowMarkError);
  };

  // The Move back dialog is open: the old box was not drawn then either
  if (overlay.kind === "returning") toast.dismiss(OVERLAY_TOAST_ID);
  else if (visibleError) {
    const retry = visibleError.retryView;

    toast.error(visibleError.message, {
      id: OVERLAY_TOAST_ID,
      action: retry ? { label: "Retry", onClick: () => resolveView(retry) } : undefined,
      onDismiss: dismiss,
      onAutoClose: dismiss,
    });
  } else if (overlay.kind === "adopted") {
    toast("Board added to the project canvas.", {
      id: OVERLAY_TOAST_ID,
      action: {
        label: "Undo",
        onClick: () =>
          setOverlay((current) =>
            current.kind === "adopted"
              ? { kind: "returning", target: current.target, error: current.error }
              : current,
          ),
      },
      onDismiss: dismiss,
      onAutoClose: dismiss,
    });
  } else toast.dismiss(OVERLAY_TOAST_ID);
}, [visibleError?.message, visibleError?.retryView, overlay.kind, rowMarkError, resolveView]);
```

`visibleError` is a new object on every render while a row-marks failure shows (`:372`), so the effect depends on its `message` and `retryView` (the same object until the next failure, or `null`), not on the object; otherwise it raises the toast again on each render, and each call adds an entry to the notification centre. `toast.dismiss` does not call `onDismiss` (only the toast's close button and a swipe do), so closing the toast for the Move back dialog leaves the overlay alone. The old box showed Retry and Undo together when a failure arrived while the adoption message was up. A toast has one action, so the failure wins; its dismissal returns to idle, as Dismiss did. Delete both copies of `.cnv-overlay-toast`, `.cnv-overlay-toast[data-state="failed"]`, `-text` and `-actions` (`app.css` 573 to 607 and 609 to 643). [Layers](layers.md) counts the `z-index: 1000` in those blocks and gives the same move.

### B. Board status stack

Waits on [Open questions](#open-questions). Do not move it with variant A.

### C. Failure kept in a floating status bar → `toast.error`

The bar keeps its connecting and live phases with End call. Only the failure moves: report it with `toast.error` and go back to idle, so the bar closes.

```tsx
// Before: plugins/voice-mode/app.tsx:43, in finish()
setView(message ? { phase: "error", message } : { phase: "idle" });

// After
import { toast } from "sonner";

setView({ phase: "idle" });

if (message) toast.error(message);
```

```tsx
// Before: plugins/voice-mode/app.tsx:146, in toggle()
setView({
  phase: "error",
  message: "Open Omnyo over HTTPS or localhost to use Voice Mode.",
});

// After
toast.error("Open Omnyo over HTTPS or localhost to use Voice Mode.");
```

Then drop `{ phase: "error"; message: string }` from `View` (`:9`), give the bar's `span` a plain `role="status"` and only the live and connecting texts (`:203`), and make the button End call only (`:210`, `onClick={() => window.dispatchEvent(new Event(toggleEvent))}`). Voice Mode has no `sonner`: add `"sonner": "^1.7.4"` to its `devDependencies` in the same separate install commit as Canvas.

## Leave alone

| Site | Why |
| --- | --- |
| The host's own toaster: [`app-toast.tsx`](../../../apps/app/src/components/ui/app-toast.tsx), [`AppToasterView.tsx`](../../../apps/app/src/components/AppToasterView.tsx), Sonner's restyle in [`app.css:1853`](../../../apps/app/src/app.css) | The owner |
| Calls to `toast`, `appToast`, `pluginToast` or `sonnerToast` | Already on the host toaster. Which successes go is [Success toasts](success-toasts.md). |
| Voice Mode's call bar while connecting or live ([`plugins/voice-mode/app.tsx:202`](../../../plugins/voice-mode/app.tsx), `fixed bottom-6 … shadow-lg`) | The controls of a call. It stays while the call runs, with End call. Its `error` phase is variant C. |
| Push Notifications' chat notice stack ([`plugins/push-notifications/chat-notices.tsx:214`](../../../plugins/push-notifications/chat-notices.tsx)) | A card for each chat that needs you, placed beside the composer, with quick answers to the chat's question, a countdown and "+N more waiting". A Sonner toast holds one action. |
| The terminal's connection notice ([`ThreadTerminalView.tsx:1891`](../../../apps/app/src/components/thread/terminal/ThreadTerminalView.tsx)) | "Terminal disconnected" or "Reconnecting…" over the terminal, shown for as long as that is true. A status of the terminal, with no button. |
| The archive storage card ([`ArchiveStorageCleanupBannerHost.tsx:258`](../../../apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx)) | An offer that waits for Turn on or Not now. It does not time out, so it is not a toast. |
| Monaco's "Disk version loaded." with Undo ([`plugins/monaco-editor/app.tsx:602`](../../../plugins/monaco-editor/app.tsx)) | A row in the editor's file-conflict strip, beside the file it describes. It does not float. |
| The image caption in the Tasks lightbox ([`attachments.tsx:160`](../../../plugins/tasks/views/detail/attachments.tsx)) | A caption over an image ([Scrims](scrims.md)). |
| Toast-like pictures in the marketing site (`apps/web`, `.dk-toast`, `.fv-*-toast`) | Illustrations of the app, outside app and plugin code. The inventory does not scan `apps/web`. |

## Check your work

- Canvas: `node scripts/build-queue.mjs --label toasts -- pnpm --filter omnyo-plugin-canvas exec vitest run tests/project-entry-points.test.tsx`. Lines 580 and 829 expect `alert.className` to contain `cnv-overlay-toast`, and the test clicks Dismiss. Mock `sonner` as [`plugins/side-chat/app.test.tsx:11`](../../../plugins/side-chat/app.test.tsx) does, but with a `toast` that can be called and has `error` and `dismiss` (the recipe uses all three): `const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), dismiss: vi.fn() }));` then `vi.mock("sonner", () => ({ toast }));`. Assert the `toast.error` call, its message and its Retry action instead, and call the `onDismiss` it was given where the test clicked Dismiss.
- Voice Mode: `node scripts/build-queue.mjs --label toasts -- pnpm --filter omnyo-plugin-voice-mode exec vitest run app.test.tsx`. "makes permission denial visible while the sidebar is closed" (`app.test.tsx:116`) finds an `alert` and clicks Dismiss; mock `sonner` the same way and expect `toast.error` with "Microphone permission denied" and no bar. [`loading-skeleton.test.tsx:122`](../../../standalone-plugins/canvas/tests/loading-skeleton.test.tsx) checks that a failure is not inside `.cnv-project-toast`; keep it passing.
- Skill Discovery has no Vitest suite (the [package table](README.md#packages) says "none"): typecheck it with `node scripts/build-queue.mjs --label toasts -- pnpm --filter omnyo-plugin-skill-discovery typecheck`, then try it in the app.
- In the app: edit a collection link in Skill Discovery. The toast appears bottom right of the window (top centre on a phone), Undo restores the link, and the notification centre lists it. Press Undo from the notification centre after another edit: the library store refuses a stale revision ("The library changed. Reload it before saving your edit.", `library-store.ts:63`) and the page shows that error.
- Canvas: adopt a board from a chat, press Undo, and the Move back dialog opens. Break a canvas link and the error toast offers Retry.
- Light and dark, Reduce Motion (Sonner's own handling), VoiceOver reads the message once, a coarse pointer can reach the action, and the toast still reads in forced colours.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "plugin-toast",
      "tag": "div|section|aside|p",
      "pattern": "className=\"(?:[^\"]*\\s)?[a-z][a-z0-9-]*-toast(?=[\\s\"])",
      "unless": "className=\"(?:[^\"]*\\s)?cnv-project-toast(?=[\\s\"])",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "A message box drawn by plugin CSS, with its own Undo, Retry and dismiss buttons (variant A). Move it to `toast` from `sonner`."
    },
    {
      "id": "board-status-stack",
      "tag": "div",
      "pattern": "className=\"(?:[^\"]*\\s)?cnv-project-toast(?=[\\s\"])",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "Canvas's pills over the project board (variant B). Waits on Open questions."
    },
    {
      "id": "toast-css",
      "pattern": "^\\s*\\.[a-z][a-z0-9_-]*-toasts?\\s*\\{",
      "fileTypes": ["css"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "The CSS block that places a hand-built toast or toast stack. Delete it with its toast; the board stack's blocks wait with it."
    }
  ],
  "sites": [
    { "file": "plugins/voice-mode/app.tsx", "symbol": "VoiceControls, error phase", "note": "The call bar keeps a failed call's error with Dismiss until pressed (variant C). Report it with `toast.error` and go back to idle; the bar keeps its connecting and live phases.", "lines": [307] },
    {"file": "standalone-plugins/chat-topics/components/decision-inbox.tsx", "symbol": "Undo and dismiss", "lines": [705, 709], "note": "Use the shared toasts pattern."}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**15 matching lines in 8 files** (standalone plugins 15), plus 2 listed by hand.

### `plugin-toast` — 3 elements in 3 files

A message box drawn by plugin CSS, with its own Undo, Retry and dismiss buttons (variant A). Move it to `toast` from `sonner`.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/project-entry-points.tsx](../../../standalone-plugins/canvas/components/project-entry-points.tsx) | 529 |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | 701 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 2302 |

### `board-status-stack` — 6 elements in 1 files

Canvas's pills over the project board (variant B). Waits on Open questions.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2415, 2421, 2427, 2433, 2466, 2493 |

### `toast-css` — 6 lines in 4 files

The CSS block that places a hand-built toast or toast stack. Delete it with its toast; the board stack's blocks wait with it.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 565 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 396, 410, 1374 |
| [standalone-plugins/chat-topics/decision-inbox.css](../../../standalone-plugins/chat-topics/decision-inbox.css) | 469 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 1102 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/voice-mode/app.tsx](../../../plugins/voice-mode/app.tsx) | `VoiceControls, error phase`, lines 307 | The call bar keeps a failed call's error with Dismiss until pressed (variant C). Report it with `toast.error` and go back to idle; the bar keeps its connecting and live phases. |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | `Undo and dismiss`, lines 705, 709 | Use the shared toasts pattern. |

<!-- inventory:end -->

## Open questions

- **Owner:** Canvas's board status stack (`project.tsx:2405`, `.cnv-project-toasts`) mixes three things. The load failure with Reload and "Board added to the project canvas." with "Move back…" are an error and an Undo hint, which `DESIGN.md` gives to toasts. The two waits ("Opening {view}…", "Finding the linked module…") last only while a request runs and belong to the board. "Showing 64 of N sections" is true for as long as the board is zoomed out, so a toast that times out would hide it while it still holds. Should the failure and the adoption message move to `toast.error` and `toast`, and the waits and the zoom hint stay on the board as a status line? **Until decided:** leave the whole stack as it is; move only variant A.
- **Owner:** A plugin toast's `action` is recorded in the notification centre as an entry action ([`plugin-toast-recording.ts:49`](../../../apps/app/src/lib/notifications/plugin-toast-recording.ts)), so an Undo stays pressable there after the toast has closed and the state has moved on. `appToast`'s own `undo` removes the notification once used, but plugins cannot reach `appToast`. Should the plugin shim record an action labelled "Undo" as an undo, or not record it at all? **Until decided:** pass Undo as `action`, and make its handler safe to run late: Skill Discovery's store rejects a stale revision, and Canvas's Undo does nothing unless the overlay is still `adopted` (its `setOverlay` updater checks), then opens the Move back dialog, which loads the project again (`project-return.tsx:58`).
