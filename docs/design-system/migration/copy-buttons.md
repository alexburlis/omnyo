# Copy buttons

Hand-built copy buttons, with their own copied flags, timers and toasts, move onto the shared copy-button module. Target: [Copy button](../components/copy-button.md).

The shared module (`@omnyo/shared-ui/copy-button`) has `CopyActionButton`, a text [Button](../components/button.md) that reads Copy and then Copied for 1500 ms, and `useCopyFeedback(copyText, resetMs = 1500)`, the hook under it. Both confirm in place and announce through a `role="status"` line. Text buttons can move now. Icon-only copy buttons and text buttons with a copy icon wait for the additions in [Build first](#build-first): `CopyIconButton`, `CopyGlyph` and an `icon` prop on `CopyActionButton`.

Ownership:

- A copy button is owned here even when it is also a hand-made icon button. The [icon-buttons](icon-buttons.md) page excludes these sites. Hand-made focus rings on them belong to [focus-rings](focus-rings.md).
- A `title` that swaps to "Copied" disappears with the copy state, so it is owned here. Other `title` use in the same files belongs to [tooltips](tooltips.md).
- Copy items in menus are not this family: `DESIGN.md` gives them `copyToClipboardWithToast` (app) and `experimental_copyToClipboard` (plugin), with a toast.

## Spot it

| Variant | Real snippet | Where |
| --- | --- | --- |
| A copied flag with its own timer | `const [copied, setCopied] = useState(false);` … `timerRef.current = setTimeout(() => setCopied(false), 1500);` | `plugins/connect/app.tsx` `QuietCopyButton` (a copy of `CopyActionButton` without the status line); `plugins/docs/app.tsx` `InlineDocument`; `plugins/inline-vis/app.tsx` `CopyDocumentAction`; `plugins/monaco-editor/components/FileToolbar.tsx` `CopyablePath`; `plugins/team-chat/app/ChannelTimeline.tsx` `MessageRow` (`copiedLink`) |
| A copy state with failed or manual steps | `useState<"idle" \| "copied" \| "failed">("idle")` with a 1800 ms reset | `plugins/automations/workflow-draft-reader.tsx` `CopyDraftButton`; `plugins/connect/app.tsx` `UrlHero` (`"idle" \| "copied" \| "manual"`, selects the URL and reads "Press ⌘C" when the write fails); `plugins/plugin-api-docs/src/surface-card.tsx` `SurfaceCard` (`copying`, `copied`, `failed`, 2000 ms); `standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx` (`{ phase: "copied" }`, 1800 ms, ignores whether the write worked) |
| The app hook driving a Button's icon and label | `const { copied, copy } = useClipboardCopy({ text: shownCommand });` … `<Icon name={copied ? "Check" : "Copy"} aria-hidden />{copied ? "Copied" : "Copy"}` | `apps/app/src/components/dialogs/AddMachineDialog.tsx` `MachineLaunchCommand` (two buttons); `apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx`; `apps/app/src/components/tools/PluginDetail.tsx` `PluginLocalSource` (swaps a `ResourceActionButton` icon and tooltip) |
| A copy that confirms with a toast, or not at all | `onClick={() => void copyToClipboardWithToast(pairing.code)}` on an icon-only `Button size="sm"` | `apps/app/src/components/settings/MobileAppSection.tsx`; `apps/app/src/components/onboarding/OnboardingViews.tsx` (three buttons; `OnboardingFlow.tsx:267` passes `copyToClipboardWithToast`); `apps/app/src/components/secondary-panel/BrowserTabDeck.tsx`; `apps/app/src/components/settings/UpdatesSettingsSection.tsx`; `apps/app/src/views/thread-detail/ThreadDetailHeader.tsx` (raw 20 px button). No confirmation on success: `plugins/account-pool/NativeClaudeProfiles.tsx`, `standalone-plugins/glance/components/dev-servers.tsx` (raw 24 px button) |
| The app's `CopyButton` restyled with `className` | `<CopyButton … className="size-7 rounded-md hover:bg-state-hover hover:text-foreground" iconClassName="size-4" />` | `apps/app/src/components/ui/markdown-mermaid-diagram.tsx`, `secondary-panel/FilePreview.tsx`, `git-diff/GitDiffCardHeader.tsx`, `notifications/NotificationCenter.tsx`, `thread/timeline/TimelineCodeBlock.tsx`, `ui/error-detail.tsx`, `app-update/AppUpdateHost.tsx` |
| The app's own icon copy button | `inline-flex size-5 cursor-pointer items-center justify-center text-muted-foreground …` on a raw `<button>`, 2000 ms through `useClipboardCopy` | `apps/app/src/components/ui/copy-button.tsx` `CopyButton` |

Timings seen: 1500 ms (shared hook, connect, docs, inline-vis, monaco-editor, team-chat), 1800 ms (automations, state-machines), 2000 ms (app `useClipboardCopy`, plugin-api-docs).

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app/src`, `packages/*` | `import { CopyActionButton, useCopyFeedback } from "@omnyo/shared-ui/copy-button";` In the app, `@/components/ui/copy-button` is the app's own module (`CopyButton`, `CopyGlyph`, `CopyableInlineLabel`), not the shared one. |
| `plugins/*` | `import { CopyActionButton, useCopyFeedback } from "@/components/ui/copy-button";` Required in the forkable plugins listed in `scripts/forkable-plugins.json` (docs, inline-vis, monaco-editor, plugin-api-docs, automations, account-pool here). `connect` and `team-chat` import `@omnyo/shared-ui/<module>`; follow the file's other shared imports. |
| `standalone-plugins/*` | `import { CopyActionButton, useCopyFeedback } from "@omnyo/shared-ui/copy-button";` (every standalone plugin in this repository imports `@omnyo/shared-ui/<module>`). `glance` and `state-machines` already depend on `"@omnyo/shared-ui": "workspace:*"`. |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/copy-button.json` (from `packages/plugin-registry/r/copy-button.json`, which pulls in `button` and `utils`), then `@/components/ui/copy-button`. |

`onCopyText` writes the text and returns whether it worked. Pass the writer for where you are:

| Where | Writer |
| --- | --- |
| App | `(text) => copyToClipboard({ text })`, `copyToClipboard` from `@/lib/clipboard` (desktop shell, then Clipboard API, then `execCommand("copy")`) |
| Plugin, standalone plugin | `(text) => experimental_copyToClipboard({ text })` from `@omnyo/plugin-sdk/app`. It resolves to a boolean. |

Replace a direct `navigator.clipboard.writeText` (inline-vis) with the writer. The SDK's writer goes through Omnyo's own clipboard path (native in Omnyo Desktop, so it works without window focus or a secure origin), resolves `false` when every path fails, and never rejects (`packages/plugin-sdk/src/app-contract.ts`).

### Every variant

1. Delete the `copied` (or `copyState`) `useState`, its timer ref, its `setTimeout` and its cleanup `useEffect`.
2. Use `CopyActionButton` for a text button, or `useCopyFeedback` when the trigger must stay what it is (a link-styled path, a resource action). Keep `label` (the `aria-label`) naming what is copied: "Copy URL", "Copy replication command".
3. Confirm in place. Drop the success toast. Keep an error toast only where the site had one, by showing it from `onCopyText` before it returns `false`.
4. With `useCopyFeedback`, add the status line yourself, right after the trigger: `<span role="status" className="sr-only">{copied ? "Copied" : null}</span>`.
5. Drop a `title` that swaps to "Copied". If the button needs a hover label, wrap it in a [Tooltip](../components/tooltip.md).
6. Keep the timing at the hook's 1500 ms. Sites at 1800 ms or 2000 ms move to 1500 ms (see Open questions).

### Copied flag in a text button → `CopyActionButton`

```tsx
// Before: plugins/connect/app.tsx
function QuietCopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // … cleanup effect, copy() with setTimeout(() => setCopied(false), 1500)
  return (
    <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={copy} aria-label={label}>
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

// After: delete QuietCopyButton and render the shared part where it was used
import { CopyActionButton } from "@omnyo/shared-ui/copy-button";
import { experimental_copyToClipboard } from "@omnyo/plugin-sdk/app";

<CopyActionButton
  text={text}
  label={label}
  onCopyText={(value) => experimental_copyToClipboard({ text: value })}
/>
```

The defaults (`variant="ghost"`, `size="sm"`, `text-muted-foreground`) are what `QuietCopyButton` drew. The status line is new. Do the same for `plugins/account-pool/NativeClaudeProfiles.tsx` `MachineProfiles` ("Copy command", `variant="outline"`, `size="default"`, `idleLabel="Copy command"`). It keeps its failure line by calling `setError("Select the command above to copy it.")` inside `onCopyText` before returning `false`.

### Text button with a copy icon → `CopyActionButton icon` (after Build first)

```tsx
// Before: apps/app/src/components/dialogs/AddMachineDialog.tsx
const { copied, copy } = useClipboardCopy({ text: shownCommand });
…
<Button type="button" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" disabled={expired || unavailable} onClick={() => void copy()}>
  <Icon name={copied ? "Check" : "Copy"} aria-hidden />
  {copied ? "Copied" : "Copy"}
</Button>

// After
import { CopyActionButton } from "@omnyo/shared-ui/copy-button";
import { copyToClipboard } from "@/lib/clipboard";

<CopyActionButton
  icon
  text={shownCommand}
  label="Copy command"
  variant="default"
  size="sm"
  className="text-control-primary-foreground"
  disabled={expired || unavailable}
  onCopyText={(value) => copyToClipboard({ text: value })}
/>
```

`CopyActionButton` adds `text-muted-foreground`; on a filled `default` button pass the variant's own text colour back, as above. The `h-7 gap-1.5 px-2.5 text-xs` resize is a [control-heights](control-heights.md) site: pick `size="default"` (28 px) or leave `sm` (24 px). "Copy full command" on the same row becomes a second `CopyActionButton` with `idleLabel="Copy full command"` and `copiedLabel="Copied full command"`.

The same recipe fits these sites, with what each passes:

| Site | Props |
| --- | --- |
| `ProviderCliInstallLogDialog.tsx` | `icon`, `variant="soft"`, `size="xs"`, `idleLabel="Copy log"`, `label="Copy log"`. Drop `successMessage` (the toast) |
| `plugins/automations/workflow-draft-reader.tsx` `CopyDraftButton` | Wait: it shows "Copy failed" in the button, which `CopyActionButton` cannot (see Open questions). Then: `icon`, `idleLabel="Copy draft"`, `label="Copy draft"`. Keep the reset on `draft.name` by passing `key={draft.name}` |
| `plugins/connect/app.tsx` `UrlHero` | `icon`, `variant="outline"`, `idleLabel="Copy"`, `label="Copy URL"`. Keep the manual fallback inside `onCopyText`: on `false`, call `selectUrl()` and show "Press ⌘C" in a status line next to the field |
| `standalone-plugins/state-machines/.../RunOverviewScreen.tsx` | `icon`, `label="Copy replication command"`. Return the write's result instead of ignoring it |
| `apps/app/src/components/onboarding/OnboardingViews.tsx` "Copy link" | `icon`, `idleLabel="Copy link"`, `label="Copy link"`. Make `onCopy` return the boolean from `copyToClipboard` instead of `copyToClipboardWithToast` |
| `apps/app/src/components/secondary-panel/BrowserTabDeck.tsx` `BrowserTabElsewhere` | `icon`, `idleLabel="Copy link"`, `label="Copy link"`. Drop "Link copied" |
| `plugins/plugin-api-docs/src/surface-card.tsx` `SurfaceCard` | `icon`, `size="sm"`, `idleLabel="Copy for agent"`. Wait: it shows "Copying…" and an `AlertCircle` on failure, which `CopyActionButton` cannot (see Open questions). Then: on mobile it hides the label (`sr-only`); use `CopyIconButton` there instead |

### Icon-only copy → `CopyIconButton` (after Build first)

```tsx
// Before: plugins/inline-vis/app.tsx
function CopyDocumentAction({ file, content }: { file: string; content: string }) {
  const [copied, setCopied] = useState(false);
  // … effect resetting after DOCUMENT_COPIED_MS (1_500)
  return (
    <button
      type="button"
      aria-label={`Copy ${file}`}
      title={copied ? "Copied" : "Copy Markdown"}
      className={DOCUMENT_ACTION_CLASS}
      onClick={() => {
        void navigator.clipboard.writeText(content).then(() => setCopied(true), () => undefined);
      }}
    >
      <Icon name={copied ? "Check" : "Copy"} aria-hidden className="size-3.5" />
    </button>
  );
}

// After
import { CopyIconButton } from "@/components/ui/copy-button";
import { experimental_copyToClipboard } from "@omnyo/plugin-sdk/app";

<CopyIconButton
  text={content}
  label={`Copy ${file}`}
  size="icon"
  onCopyText={(value) => experimental_copyToClipboard({ text: value })}
/>
```

Pick the size from the old box:

| Old box | `size` | Mouse / touch |
| --- | --- | --- |
| 20 px (`size-5`): app `CopyButton`, `ThreadDetailHeader`, docs `DocumentAction` | `icon-xs` (default) | 20 / 36 px |
| 22 to 24 px (`size-6`, `p-1` around a 14 px icon, an icon-only `Button size="sm"`): glance, team-chat, `PluginDetail`, `MobileAppSection`, `OnboardingViews` | `icon-sm` | 24 / 32 px |
| 28 px and up (`size-7`, inline-vis `size-11`) | `icon` | 28 / 36 px |

Inline-vis's `DOCUMENT_ACTION_CLASS` is 44 px at every pointer and shared with `OpenPreviewAction`; moving it to 28 px is an [icon-buttons](icon-buttons.md) decision, so move both together.

Per site:

| Site | Notes |
| --- | --- |
| `plugins/docs/app.tsx` `InlineDocument` | Replace the `DocumentAction` with `label={copied ? "Copied" : "Copy"}` by `<Tooltip><TooltipTrigger asChild><CopyIconButton … label="Copy" disabled={!state.loaded} /></TooltipTrigger><TooltipContent>Copy</TooltipContent></Tooltip>`. Keep the "Could not copy the document" toast inside `onCopyText` |
| `plugins/team-chat/app/ChannelTimeline.tsx` `MessageRow` | `size="icon-sm"`, `label="Copy link"`, `copiedLabel="Copied link"`. `onCopyLink` returns nothing today; make it return the write's boolean. Keep `setTouchActionsOpen(false)`: call it in `onCopyText`. The `Link` glyph becomes the copy glyph, and the green `text-success-foreground` check goes |
| `standalone-plugins/glance/components/dev-servers.tsx` `ServerListRow` | `size="icon-sm"`, `label={`Copy URL for ${endpoint}`}`. Drop `title="Copy URL"` |
| `apps/app/src/views/thread-detail/ThreadDetailHeader.tsx` `ThreadComposerDetails` | `size="icon-xs"`, `label={checkout.copyLabel ?? "Copy"}`. Write with `copyToClipboardWithToast(value, { successMessage: null, errorMessage: checkout.copyErrorMessage ?? "Failed to copy value" })`; `copySuccessMessage` is no longer shown |
| `apps/app/src/components/settings/MobileAppSection.tsx` `MemberMobilePairingSection`, `OnboardingViews.tsx` `AgentSignInGuide` code and `CopyableLine` | `size="icon-sm"` for the icon-only `size="sm"` Buttons (24 px high, 32 px on touch, as before). Return the write's result instead of toasting |
| `apps/app/src/components/tools/PluginDetail.tsx` `PluginLocalSource` | `size="icon-sm"` in a Tooltip reading "Copy path", `label={`Copy plugin path: ${path}`}`, writer `copyToClipboardWithToast(value, { successMessage: null, errorMessage: "Failed to copy path." })` |
| `apps/app/src/components/settings/UpdatesSettingsSection.tsx` `OmnyoAppUpdateRows` | `RowStateControl` takes one `actionIcon`. Call the hook at the top of `OmnyoAppUpdateRows` (line 474; the function returns early in several branches, so not inside the `updateAvailable` branch at line 714): `const { copied, copy } = useCopyFeedback((text: string) => copyToClipboardWithToast(text, { successMessage: null, errorMessage: "Couldn't copy upgrade command" }))`. Pass `actionIcon={copied ? "Check" : "Copy"}` and `onClick={() => void copy(systemVersion.upgradeCommand)}`. Render `<span role="status" className="sr-only">{copied ? "Copied" : null}</span>` beside the `RowStateControl`, in a fragment as the same `row(…)` indicator. `UpdatesSettingsSection.test.tsx:1271` finds the button by name and keeps passing |

### A path that copies itself → `useCopyFeedback`

`plugins/monaco-editor/components/FileToolbar.tsx` `CopyablePath` is a start-truncated, link-styled path. The app's `CopyableInlineLabel` is app-only and truncates at the end, so keep the button and swap only its state:

```tsx
// Before
const [copied, setCopied] = useState(false);
const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
// … cleanup effect
const copy = useCallback(() => {
  void experimental_copyToClipboard({ text: path }).then((copiedPath) => {
    if (!copiedPath) { toast.error("Failed to copy file path"); return; }
    setCopied(true);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1500);
  });
}, [path]);
…
<button type="button" onClick={copy} title={copied ? "Copied" : "Copy file path"} aria-label="Copy file path" …>

// After
import { useCopyFeedback } from "@/components/ui/copy-button";

const { copied, copy } = useCopyFeedback(async (value: string) => {
  const written = await experimental_copyToClipboard({ text: value });
  if (!written) toast.error("Failed to copy file path");
  return written;
});
…
<button type="button" onClick={() => void copy(path)} aria-label="Copy file path" …>
  <bdi>{path}</bdi>
</button>
<span role="status" className="sr-only">{copied ? "Copied" : null}</span>
```

The `title` holding "Copy file path" is a [tooltips](tooltips.md) site. The path styling stays: [link-buttons](link-buttons.md) leaves start-truncated path links alone.

### The app's `CopyButton` and its callers (after Build first)

`apps/app/src/components/ui/copy-button.tsx` keeps its exported names, so callers keep their imports:

```tsx
// After: apps/app/src/components/ui/copy-button.tsx
import { CopyIconButton, CopyGlyph } from "@omnyo/shared-ui/copy-button";
export { CopyGlyph };

export const CopyButton = forwardRef<HTMLButtonElement, CopyButtonProps>(
  function CopyButton({ text, label = "Copy to clipboard", successMessage = null, errorMessage, imageUrl, ...rest }, ref) {
    return (
      <CopyIconButton
        ref={ref}
        text={text}
        label={label}
        onCopyText={(value) =>
          !value && !imageUrl
            ? false
            : copyToClipboardWithToast(value, { successMessage, errorMessage, imageUrl })
        }
        {...rest}
      />
    );
  },
);
```

`errorMessage` keeps its default "Failed to copy" through `copyToClipboardWithToast`. `CopyableInlineLabel` stays app-only and uses the shared `CopyGlyph`. Every caller now gets the ghost hover fill, Button's focus ring and a 36 px touch size. Then delete the restyling each caller added:

| Caller | Today | After |
| --- | --- | --- |
| `markdown-mermaid-diagram.tsx` `MermaidDiagramDialog` | `className="size-7 rounded-md hover:bg-state-hover hover:text-foreground"`, `iconClassName="size-4"` | `size="icon"`, no `className`, no `iconClassName` |
| `FilePreview.tsx` `FilePreviewHeader` | `cn(FILE_PREVIEW_HEADER_ICON_BUTTON_CLASS, "shrink-0 rounded-md hover:bg-state-hover hover:text-foreground")` | `size="icon-xs"`, `className="shrink-0"`. `FILE_PREVIEW_HEADER_ICON_BUTTON_CLASS` is shared with the header's other buttons; it goes with [icon-buttons](icon-buttons.md) |
| `GitDiffCardHeader.tsx` | `className="rounded-md hover:bg-state-hover"` | No `className` |
| `NotificationCenter.tsx` `NotificationCopyButton` | `cn(ROW_ACTION_CLASS, "size-auto")`, `iconClassName="size-3.5"` | `size="icon-sm"`, no `className`, no `iconClassName`. Once [icon-buttons](icon-buttons.md) has moved Dismiss (line 236), this is the last user of `ROW_ACTION_CLASS`: delete the constant (line 54) in the same change |
| `TimelineCodeBlock.tsx` `TimelineDetailHeader` | `className="ml-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"` | `className="ml-auto"` |
| `error-detail.tsx` | `className="absolute right-1 top-1 rounded"` | `className="absolute right-1 top-1"` |
| `AppUpdateHost.tsx` `AppUpdateResultDialog` | `className="absolute right-2 top-2 z-10 opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100"`, `iconClassName="size-3"`, `successMessage="Update log copied"` | Keep the placement and opacity classes; drop `iconClassName` and `successMessage` |

`MessageActionBar.tsx` passes only layout classes and needs no change, but its copy action now gets a hover fill that its sibling actions (`ACTION_BUTTON_CLASS`, raw 20 px buttons) lack until [icon-buttons](icon-buttons.md) moves them.

### When the target lacks what a site needs

Do not keep a local copy. Add it to `packages/shared-ui/src/components/ui/copy-button.tsx`, its catalog page `apps/app/src/components/ui/copy-button.stories.tsx` and [Copy button](../components/copy-button.md) in one commit, regenerate the registry item, then migrate. Not yet decided: a failed label in the button (automations, plugin-api-docs), and a busy "Copying…" step (plugin-api-docs); see Open questions.

## Leave alone

| Site | Why |
| --- | --- |
| Copy items in context and dropdown menus (`ContextMenuItem` with `copyToClipboardWithToast`, plugin `ResourceOverflowMenuItem` with `experimental_copyToClipboard`) | `DESIGN.md` "Copying text": a menu item copies with a toast. The rules do not match them. |
| `plugins/storage-retention/app.tsx` `copyPath` and `copyStatus` | Menu items whose result shows in one status line under the list. Not a button. The rule skips `copyStatus`. |
| `plugins/account-pool/app.tsx` `useCopyToClipboard` | Already built on `useCopyFeedback`, with a select-the-text fallback and its own status lines. Its sign-in code `Button` (`size-9 … max-sm:pointer-coarse:size-11`) is an [icon-buttons](icon-buttons.md) site. |
| `apps/app/src/components/settings/TeamSettingsPage.tsx` | Already `CopyActionButton`. |
| `apps/app/src/lib/clipboard.ts` `useClipboardCopy`, `packages/shared-ui/src/components/ui/copy-button.tsx` | The owners. Excluded. Delete `useClipboardCopy` once its last caller is gone (`CopyableInlineLabel` and the three app sites above). |
| `apps/app/src/components/ui/copy-button.tsx` `CopyableInlineLabel` | The app's end-truncated copyable text: one button holding the text and a hover-revealed `CopyGlyph`, inside a context menu with a copy item. It is a label, not a copy button, and stays app-only; after Build first it only swaps in the shared `CopyGlyph` (see the recipe above). |
| `apps/app/src/components/secondary-panel/FilePreviewChrome.tsx` path button | A start-truncated path whose click copies with a toast, with a two-item menu (file path, relative path). `CopyableInlineLabel` truncates at the end and has one item. Leave until it can do both (Open questions). |
| `plugins/automations/workflow-draft-reader.tsx` `CopyDraftButton`, `plugins/plugin-api-docs/src/surface-card.tsx` `SurfaceCard` | They show a failed state ("Copy failed", an `AlertCircle`) or a busy one ("Copying…") that `CopyActionButton` cannot, so moving them now would silence a failed copy. Leave until the second open question is decided; the inventory counts them as left alone. |
| `apps/app/src/components/thread/timeline/TurnGitPill.tsx` commit rows | The whole row copies its SHA with a toast; it is a row ([list-rows](list-rows.md)), and its `title` is a [tooltips](tooltips.md) site. |
| `standalone-plugins/glance/components/dev-servers.tsx` popover row "Copy URL" | A menu row in a popover that closes on click. |
| `plugins/account-usage/components/account-repair.tsx` `openPage` | Copies the code as a side effect of opening the sign-in page; there is no copy button. |
| `packages/plugin-sdk/src/testing/app.tsx` | The SDK's test harness. |

## Check your work

- Search: `node scripts/design-system-inventory.mjs --page copy-buttons.md --preview` lists what is left.
- App tests, one file at a time through the queue, for example `node scripts/build-queue.mjs --label copy-buttons -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts src/components/dialogs/AddMachineDialog.test.tsx`. Others beside the sites: `src/components/dialogs/AddMachineDialog.expiry.test.tsx`, `src/views/thread-detail/ThreadDetailHeader.test.tsx`, `src/components/settings/MobileAppSection.test.tsx`, `src/components/onboarding/OnboardingViews.test.tsx`, `src/components/settings/UpdatesSettingsSection.test.tsx`, `src/components/secondary-panel/BrowserTabDeck.browser-view-ordering.test.tsx`, and for the `CopyButton` callers `src/components/thread/timeline/MessageActionBar.test.tsx`, `src/components/thread/timeline/TimelineCodeBlock.test.tsx`, `src/components/ui/markdown-mermaid-diagram.render.test.tsx`, `src/components/secondary-panel/FilePreview.test.tsx`, `src/components/app-update/AppUpdateHost.test.tsx`.
- Plugin tests: `node scripts/build-queue.mjs --label copy-buttons -- pnpm --filter <package> test`. Packages: `omnyo-plugin-connect`, `omnyo-plugin-simple-notes` (`plugins/docs`), `omnyo-plugin-inline-vis`, `omnyo-plugin-monaco-editor`, `omnyo-plugin-plugin-api-docs`, `omnyo-plugin-team-chat`, `omnyo-plugin-automations`, `omnyo-plugin-account-pool`, `omnyo-plugin-state-machines`, `omnyo-plugin-glance`. Tests that assert "Copied" in a `title` or a toast change to the status line.
- Registry: `node scripts/build-queue.mjs --label copy-buttons -- pnpm --filter @omnyo/plugin-registry test` (checks that `r/copy-button.json` matches the source).
- Catalog: `pnpm --filter @omnyo/app storybook`, Components → Copy button (`components--copy-button--overview`). Compare with the `ghost`, `soft` and `outline` specimens.
- Light and dark: the glyph is `text-muted-foreground` and turns `text-foreground` on hover; on a filled button pass the fill's text colour.
- Coarse pointer: `icon-xs` grows from 20 to 36 px; check that rows and code-block headers still fit.
- Forced colours: the glyph draws in `currentColor`; the focus ring shows on keyboard focus.
- Screen reader: one "Copied" announcement per copy, and no toast.
- Reduced motion: the glyph only fades.

## Build first

The icon-only and icon-plus-label sites wait for these additions to the existing module `packages/shared-ui/src/components/ui/copy-button.tsx` (`@omnyo/shared-ui/copy-button`). They are derived from the app's `CopyButton` and `CopyGlyph` and from the hand-written copies above, and match the proposal in [app parts](../app-parts.md#the-two-copy-buttons).

### New exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `CopyGlyph` | component | Moved unchanged from `apps/app/src/components/ui/copy-button.tsx`. Props: `copied: boolean`, `className?: string` (the wrapper), `iconClassName?: string`. Stacks a `Copy` and a `Check` icon in one grid cell, `aria-hidden="true"`. The incoming icon scales from 90 % to 100 % over `--motion-duration-base` on `--motion-ease-snappy`; the outgoing one fades over `--motion-duration-fast`; with reduced motion it only fades. Icons are 12 px (`size-3`) on their own; inside a `Button` the Button's icon rule wins: 14 px at `xs` and `icon-xs`, 16 px otherwise. |
| `CopyIconButton` | component, `forwardRef<HTMLButtonElement>` | An icon-only copy button: a `Button` with `CopyGlyph`, followed by a status line. |

### `CopyIconButton` props

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `text` | `string` | required | The text to copy. |
| `onCopyText` | `(text: string) => Promise<boolean> \| boolean` | required | Writes the text and says whether it worked, as for `CopyActionButton`. Report failures inside it; never throw. |
| `label` | `string` | required | `aria-label`. Name what is copied. Required, as on `CopyActionButton`; every app `CopyButton` caller already passes one, and the app wrapper keeps its own `"Copy to clipboard"` default. |
| `copiedLabel` | `string` | `"Copied"` | What the status line says for 1500 ms (team-chat: "Copied link"). |
| `size` | `"icon-xs" \| "icon-sm" \| "icon"` | `"icon-xs"` | 20, 24 or 28 px; 36, 32 or 36 px on a coarse pointer. |
| `variant` | `ButtonProps["variant"]` | `"ghost"` | As for `CopyActionButton`. |
| `iconClassName` | `string` | | Passed to `CopyGlyph`. |
| `className` | `string` | | Merged after `text-muted-foreground` with `cn`. Placement only. |
| other `<button>` attributes | | | Pass through to the `Button` except `type`, `onClick`, `title` and `children`: `disabled`, `aria-*`, `data-*` and the props a Radix `asChild` trigger adds, so it can sit inside `TooltipTrigger asChild` as `MessageActionBar` and `FilePreview` need. |
| `ref` | `Ref<HTMLButtonElement>` | | Forwarded to the button. |

Behaviour: `useCopyFeedback(onCopyText)` (1500 ms). A press while the check shows copies again and restarts the timer, as `useCopyFeedback` does (`copy-button.tsx:19`); the app's `useClipboardCopy` ignored such presses (`apps/app/src/lib/clipboard.ts:277`), so `CopyButton` callers change to this. Renders `<Button type="button" variant size aria-label={label} className={cn("text-muted-foreground", className)} {...rest} onClick={() => void copy(text)}>` around `<CopyGlyph copied={copied} iconClassName={iconClassName} />`, then `<span role="status" className="sr-only">{copied ? copiedLabel : null}</span>`. Focus ring (`FOCUS_RING_CLASS`), press feedback, hover fill and touch sizes come from `Button`.

### `CopyActionButton` additions

| Prop | Type | Default | Effect | Needed by |
| --- | --- | --- | --- | --- |
| `icon` | `boolean` | `false` | Renders `<CopyGlyph copied={copied} />` before the label. | `AddMachineDialog`, `ProviderCliInstallLogDialog`, connect `UrlHero`, automations, state-machines, `OnboardingViews`, `BrowserTabDeck`, plugin-api-docs |
| `disabled` | `boolean` | `false` | Passed to the `Button`. | `AddMachineDialog` (`expired \|\| unavailable`) |

### Where it lands

- Source: `packages/shared-ui/src/components/ui/copy-button.tsx`. It now also imports `Icon` from `./icon`.
- App: `apps/app/src/components/ui/copy-button.tsx` re-exports `CopyGlyph` and wraps `CopyIconButton` in `CopyButton` (recipe above).
- Registry: `pnpm --filter @omnyo/plugin-registry generate` through the queue; `r/copy-button.json` gains the `icon` dependency.
- Catalog: `apps/app/src/components/ui/copy-button.stories.tsx` imports `CopyGlyph` from `@omnyo/shared-ui/copy-button`, adds `CopyIconButton` specimens at the three sizes, a forced Copied state and `CopyActionButton icon`, and replaces the Guide line "A copy icon on its own in the app: use the app's CopyButton…" with `CopyIconButton`. Example: `apps/app/.ladle/catalog/examples/copy-button.tsx`. Page: [Copy button](../components/copy-button.md).
- Test: add `apps/app/src/components/ui/copy-button.test.tsx`; no test covers the copy buttons today. Cover the status line text, the 1500 ms reset, no change on `false`, the ref and a Tooltip trigger.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "hand-copied-state",
      "pattern": "\\[\\s*\\w*[cC]op(?:ied|yState|yStatus|yPhase)\\w*\\s*,\\s*set\\w+\\s*\\]\\s*=\\s*useState|useState<[^>]*\"copied\"",
      "unless": "copyStatus",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui/",
        "packages/plugin-registry",
        "apps/app/src/lib/clipboard.ts",
        "plugins/automations/workflow-draft-reader.tsx",
        "plugins/plugin-api-docs/src/surface-card.tsx"
      ],
      "note": "A copy button with its own copied flag or copy state and timer. Replace with `CopyActionButton`, `CopyIconButton` or `useCopyFeedback`. The two buttons with a failed or busy state are counted by `copy-state-with-failure`."
    },
    {
      "id": "copy-state-with-failure",
      "leave": true,
      "pattern": "\\[\\s*\\w*[cC]op(?:ied|yState|yStatus|yPhase)\\w*\\s*,\\s*set\\w+\\s*\\]\\s*=\\s*useState|useState<[^>]*\"copied\"",
      "paths": ["plugins/automations/workflow-draft-reader.tsx", "plugins/plugin-api-docs/src/surface-card.tsx"],
      "fileTypes": ["ts", "tsx"],
      "note": "Leave: `CopyDraftButton` (\"Copy failed\" in the button) and `SurfaceCard` (\"Copying…\" and an `AlertCircle` on failure). `CopyActionButton` has no failed or busy state, so moving them would silence a failed copy; they wait for the second open question."
    },
    {
      "id": "app-clipboard-hook",
      "pattern": "\\buseClipboardCopy\\(",
      "paths": ["apps/app/src"],
      "fileTypes": ["ts", "tsx"],
      "exclude": ["apps/app/src/lib/clipboard.ts", "apps/app/src/components/ui/copy-button.tsx"],
      "note": "The app's `useClipboardCopy` driving a Button's icon and label (2000 ms). Replace with `CopyActionButton icon` or `CopyIconButton`."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/ui/copy-button.tsx", "symbol": "CopyButton, CopyGlyph", "note": "Build first, then make `CopyButton` a wrapper around `CopyIconButton` and re-export the shared `CopyGlyph`.", "lines": [90] },
    { "file": "apps/app/src/components/ui/copy-button.tsx", "symbol": "CopyableInlineLabel", "leave": true, "lines": [132], "note": "Leave: the app's end-truncated copyable text, a button holding the text and a hover-revealed `CopyGlyph` inside a context menu with a copy item. It stays app-only; after Build first it only swaps in the shared `CopyGlyph`." },
    { "file": "apps/app/src/views/thread-detail/ThreadDetailHeader.tsx", "symbol": "ThreadComposerDetails", "note": "Raw 20 px copy button with a success toast → `CopyIconButton size=\"icon-xs\"`, error toast only.", "lines": [587] },
    { "file": "apps/app/src/components/settings/MobileAppSection.tsx", "symbol": "MemberMobilePairingSection", "note": "Icon-only `Button size=\"sm\"` copying with a toast → `CopyIconButton size=\"icon-sm\"`." },
    { "file": "apps/app/src/components/onboarding/OnboardingViews.tsx", "symbol": "AgentSignInGuide (2), CopyableLine", "note": "Copies confirmed by the toast `OnboardingFlow` passes → `CopyIconButton` for the icon-only ones, `CopyActionButton icon` for \"Copy link\"; `onCopy` returns the write's result." },
    { "file": "apps/app/src/components/secondary-panel/BrowserTabDeck.tsx", "symbol": "BrowserTabElsewhere", "note": "\"Copy link\" Button with a toast → `CopyActionButton icon`." },
    { "file": "apps/app/src/components/settings/UpdatesSettingsSection.tsx", "symbol": "OmnyoAppUpdateRows", "note": "`RowStateControl` copying the upgrade command with a toast → `useCopyFeedback` driving `actionIcon`, plus a status line." },
    { "file": "plugins/account-pool/NativeClaudeProfiles.tsx", "symbol": "MachineProfiles", "note": "\"Copy command\" with no confirmation on success → `CopyActionButton variant=\"outline\" size=\"default\"`; keep the failure line in `onCopyText`." },
    { "file": "standalone-plugins/glance/components/dev-servers.tsx", "symbol": "ServerListRow", "note": "Raw 24 px copy button with no confirmation → `CopyIconButton size=\"icon-sm\"` with `label={`Copy URL for ${endpoint}`}`; drop `title=\"Copy URL\"`.", "lines": [420] },
    { "file": "plugins/inline-vis/app.tsx", "symbol": "CopyDocumentAction", "lines": [208], "note": "Icon-only raw button on `DOCUMENT_ACTION_CLASS` that writes with `navigator.clipboard`, swaps `Copy` for `Check` and its `title` to \"Copied\" for `DOCUMENT_COPIED_MS` (its flag is counted at `:199`). `CopyIconButton` with `label={`Copy ${file}`}` and `onCopyText` returning the write's result." },
    { "file": "plugins/plugin-api-docs/src/surface-card.tsx", "symbol": "SurfaceCard", "leave": true, "lines": [277], "note": "Leave: the \"Copy for agent\" raw button with `copying`, `copied` and `failed` states (2000 ms; its state is `copy-state-with-failure`). It shows \"Copying…\" and an `AlertCircle` on failure, which `CopyActionButton` cannot, so it waits for the second open question; then `CopyActionButton icon size=\"sm\" idleLabel=\"Copy for agent\"`, and `CopyIconButton` in the mobile layout." },
    { "file": "apps/app/src/components/ui/markdown-mermaid-diagram.tsx", "symbol": "MermaidDiagramDialog", "note": "`CopyButton` resized with `size-7 rounded-md hover:bg-state-hover` and `iconClassName=\"size-4\"` → `size=\"icon\"`." },
    { "file": "apps/app/src/components/secondary-panel/FilePreview.tsx", "symbol": "FilePreviewHeader", "note": "`CopyButton` with hover fill and radius classes → `size=\"icon-xs\"`, `className=\"shrink-0\"`." },
    { "file": "apps/app/src/components/git-diff/GitDiffCardHeader.tsx", "symbol": "GitDiffCardHeader", "note": "`CopyButton className=\"rounded-md hover:bg-state-hover\"` → no className." },
    { "file": "apps/app/src/components/notifications/NotificationCenter.tsx", "symbol": "NotificationCopyButton", "note": "`CopyButton` with `ROW_ACTION_CLASS size-auto` and `iconClassName=\"size-3.5\"` → `size=\"icon-sm\"`." },
    { "file": "apps/app/src/components/thread/timeline/TimelineCodeBlock.tsx", "symbol": "TimelineDetailHeader", "note": "`CopyButton` with its own radius and focus ring → `className=\"ml-auto\"`." },
    { "file": "apps/app/src/components/ui/error-detail.tsx", "symbol": "ErrorDetail", "note": "`CopyButton className=\"… rounded\"` → keep the placement, drop `rounded`." },
    { "file": "apps/app/src/components/app-update/AppUpdateHost.tsx", "symbol": "AppUpdateResultDialog", "note": "`CopyButton` with `iconClassName=\"size-3\"` and a success toast → drop both; keep placement and opacity." },
    { "file": "standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx", "symbol": "context values, hash copy (336)", "note": "Local `IconButton icon=\"Copy\"` (28 px `.stm-icon-button`) with no confirmation → `CopyIconButton size=\"icon\"` with `label={`Copy ${entry.path}`}` and `onCopyText` returning the SDK write's result. icon-buttons moves the other `IconButton` callers." },
    { "file": "apps/app/src/components/secondary-panel/FilePreviewChrome.tsx", "symbol": "FilePreviewPath", "leave": true, "lines": [65], "note": "Leave: a start-truncated path (`TruncateStart`) whose click copies with a toast, with a two-item context menu (file path, relative path). `CopyableInlineLabel` truncates at the end and has one item, so it waits for the open question; Link buttons leaves it too." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**11 matching lines in 9 files** (plugins 6 · standalone plugins 1 · app 4), plus 17 listed by hand.

### `hand-copied-state` — 7 lines in 6 files

A copy button with its own copied flag or copy state and timer. Replace with `CopyActionButton`, `CopyIconButton` or `useCopyFeedback`. The two buttons with a failed or busy state are counted by `copy-state-with-failure`.

| File | Lines |
| --- | --- |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 332, 413 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1074 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 199 |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | 159 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 187 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 246 |

### `app-clipboard-hook` — 4 lines in 3 files

The app's `useClipboardCopy` driving a Button's icon and label (2000 ms). Replace with `CopyActionButton icon` or `CopyIconButton`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | 529, 530 |
| [apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx](../../../apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx) | 67 |
| [apps/app/src/components/tools/PluginDetail.tsx](../../../apps/app/src/components/tools/PluginDetail.tsx) | 109 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/copy-button.tsx](../../../apps/app/src/components/ui/copy-button.tsx) | `CopyButton, CopyGlyph`, lines 90 | Build first, then make `CopyButton` a wrapper around `CopyIconButton` and re-export the shared `CopyGlyph`. |
| [apps/app/src/views/thread-detail/ThreadDetailHeader.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx) | `ThreadComposerDetails`, lines 587 | Raw 20 px copy button with a success toast → `CopyIconButton size="icon-xs"`, error toast only. |
| [apps/app/src/components/settings/MobileAppSection.tsx](../../../apps/app/src/components/settings/MobileAppSection.tsx) | `MemberMobilePairingSection` | Icon-only `Button size="sm"` copying with a toast → `CopyIconButton size="icon-sm"`. |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `AgentSignInGuide (2), CopyableLine` | Copies confirmed by the toast `OnboardingFlow` passes → `CopyIconButton` for the icon-only ones, `CopyActionButton icon` for "Copy link"; `onCopy` returns the write's result. |
| [apps/app/src/components/secondary-panel/BrowserTabDeck.tsx](../../../apps/app/src/components/secondary-panel/BrowserTabDeck.tsx) | `BrowserTabElsewhere` | "Copy link" Button with a toast → `CopyActionButton icon`. |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | `OmnyoAppUpdateRows` | `RowStateControl` copying the upgrade command with a toast → `useCopyFeedback` driving `actionIcon`, plus a status line. |
| [plugins/account-pool/NativeClaudeProfiles.tsx](../../../plugins/account-pool/NativeClaudeProfiles.tsx) | `MachineProfiles` | "Copy command" with no confirmation on success → `CopyActionButton variant="outline" size="default"`; keep the failure line in `onCopyText`. |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | `ServerListRow`, lines 420 | Raw 24 px copy button with no confirmation → `CopyIconButton size="icon-sm"` with `label={`Copy URL for ${endpoint}`}`; drop `title="Copy URL"`. |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | `CopyDocumentAction`, lines 208 | Icon-only raw button on `DOCUMENT_ACTION_CLASS` that writes with `navigator.clipboard`, swaps `Copy` for `Check` and its `title` to "Copied" for `DOCUMENT_COPIED_MS` (its flag is counted at `:199`). `CopyIconButton` with `label={`Copy ${file}`}` and `onCopyText` returning the write's result. |
| [apps/app/src/components/ui/markdown-mermaid-diagram.tsx](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) | `MermaidDiagramDialog` | `CopyButton` resized with `size-7 rounded-md hover:bg-state-hover` and `iconClassName="size-4"` → `size="icon"`. |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | `FilePreviewHeader` | `CopyButton` with hover fill and radius classes → `size="icon-xs"`, `className="shrink-0"`. |
| [apps/app/src/components/git-diff/GitDiffCardHeader.tsx](../../../apps/app/src/components/git-diff/GitDiffCardHeader.tsx) | `GitDiffCardHeader` | `CopyButton className="rounded-md hover:bg-state-hover"` → no className. |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | `NotificationCopyButton` | `CopyButton` with `ROW_ACTION_CLASS size-auto` and `iconClassName="size-3.5"` → `size="icon-sm"`. |
| [apps/app/src/components/thread/timeline/TimelineCodeBlock.tsx](../../../apps/app/src/components/thread/timeline/TimelineCodeBlock.tsx) | `TimelineDetailHeader` | `CopyButton` with its own radius and focus ring → `className="ml-auto"`. |
| [apps/app/src/components/ui/error-detail.tsx](../../../apps/app/src/components/ui/error-detail.tsx) | `ErrorDetail` | `CopyButton className="… rounded"` → keep the placement, drop `rounded`. |
| [apps/app/src/components/app-update/AppUpdateHost.tsx](../../../apps/app/src/components/app-update/AppUpdateHost.tsx) | `AppUpdateResultDialog` | `CopyButton` with `iconClassName="size-3"` and a success toast → drop both; keep placement and opacity. |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | `context values, hash copy (336)` | Local `IconButton icon="Copy"` (28 px `.stm-icon-button`) with no confirmation → `CopyIconButton size="icon"` with `label={`Copy ${entry.path}`}` and `onCopyText` returning the SDK write's result. icon-buttons moves the other `IconButton` callers. |

## Left alone on purpose

2 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `copy-state-with-failure` — 2 lines in 2 files

Leave: `CopyDraftButton` ("Copy failed" in the button) and `SurfaceCard` ("Copying…" and an `AlertCircle` on failure). `CopyActionButton` has no failed or busy state, so moving them would silence a failed copy; they wait for the second open question.

| File | Lines |
| --- | --- |
| [plugins/automations/workflow-draft-reader.tsx](../../../plugins/automations/workflow-draft-reader.tsx) | 93 |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | 51 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/copy-button.tsx](../../../apps/app/src/components/ui/copy-button.tsx) | `CopyableInlineLabel`, lines 132 | Leave: the app's end-truncated copyable text, a button holding the text and a hover-revealed `CopyGlyph` inside a context menu with a copy item. It stays app-only; after Build first it only swaps in the shared `CopyGlyph`. |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | `SurfaceCard`, lines 277 | Leave: the "Copy for agent" raw button with `copying`, `copied` and `failed` states (2000 ms; its state is `copy-state-with-failure`). It shows "Copying…" and an `AlertCircle` on failure, which `CopyActionButton` cannot, so it waits for the second open question; then `CopyActionButton icon size="sm" idleLabel="Copy for agent"`, and `CopyIconButton` in the mobile layout. |
| [apps/app/src/components/secondary-panel/FilePreviewChrome.tsx](../../../apps/app/src/components/secondary-panel/FilePreviewChrome.tsx) | `FilePreviewPath`, lines 65 | Leave: a start-truncated path (`TruncateStart`) whose click copies with a toast, with a two-item context menu (file path, relative path). `CopyableInlineLabel` truncates at the end and has one item, so it waits for the open question; Link buttons leaves it too. |

<!-- inventory:end -->

## Open questions

- Three timings: the shared `useCopyFeedback` resets after 1500 ms (`packages/shared-ui/src/components/ui/copy-button.tsx:7`), the app's `useClipboardCopy` after 2000 ms (`apps/app/src/lib/clipboard.ts:271`), and hand-written copies after 1800 ms (automations, state-machines) or 2000 ms (plugin-api-docs). **Until decided:** every site you move takes the hook's 1500 ms, as the [Copy button page](../components/copy-button.md#open-questions) says; do not pass another `resetMs`.
- **Owner:** Should `CopyActionButton` show a failed state ("Copy failed" in `workflow-draft-reader.tsx:125`, an `AlertCircle` in `surface-card.tsx:298`) or a busy state ("Copying…", `surface-card.tsx:307`)? Today it shows nothing on `false`, and `experimental_copyToClipboard` leaves failure feedback to the caller (`packages/plugin-sdk/src/app-contract.ts:5052`), so moving these two would silence a failed copy. **Until decided:** leave `CopyDraftButton` and `SurfaceCard` as they are.
- `CopyableInlineLabel` is app-only and truncates at the end, while `FilePreviewChrome.tsx` and monaco-editor's `CopyablePath` are start-truncated paths that copy themselves. **Until decided:** leave `FilePreviewChrome` as it is, and in `CopyablePath` keep the button and swap only its state to `useCopyFeedback`, as the recipe shows.
