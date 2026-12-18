# Copy button

Copy text and confirm it in place.

| | |
| --- | --- |
| Family | Actions |
| Modules | `copy-button` |
| App import | `import { CopyActionButton, useCopyFeedback } from "@omnyo/shared-ui/copy-button";` |
| Plugin import | `import { CopyActionButton, useCopyFeedback } from "@/components/ui/copy-button";` In `connect` and `omnyo-account`, `@/*` points at the plugin's own folder, so import `@omnyo/shared-ui/copy-button` there. Standalone plugins in this repository import `@omnyo/shared-ui/copy-button` like the app. A plugin built outside this repository installs [`copy-button.json`](../../../packages/plugin-registry/r/copy-button.json) (pulls in `button` and `utils`) |
| Source | [`copy-button.tsx`](../../../packages/shared-ui/src/components/ui/copy-button.tsx). The app also has its own icon-only parts in [`apps/app/src/components/ui/copy-button.tsx`](../../../apps/app/src/components/ui/copy-button.tsx), described below. |
| Catalog | Components → Copy button (`components--copy-button--overview`), example [`copy-button.tsx`](../../../apps/app/.ladle/catalog/examples/copy-button.tsx), page [`copy-button.stories.tsx`](../../../apps/app/src/components/ui/copy-button.stories.tsx) |
| Tests | No unit test of its own. Registry: [`vendor-all-items.test.ts`](../../../packages/plugin-registry/src/__tests__/vendor-all-items.test.ts), [`typecheck-outside-repo.test.ts`](../../../packages/plugin-registry/src/__tests__/typecheck-outside-repo.test.ts). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A [Button](button.md) that reads Copy, writes the text through a function you pass, and reads Copied for 1.5 seconds when that function says it worked. The hook underneath lets you build your own trigger with the same timing.

Few files use the shared module yet: `CopyActionButton` in one (`apps/app/src/components/settings/TeamSettingsPage.tsx`) and `useCopyFeedback` in one (`plugins/account-pool/app.tsx`). The app's own `CopyButton` (below) is in 11 files and `CopyableInlineLabel` in one (`ThreadMetadataContent.tsx`); `CopyGlyph` is used only inside its module and the catalog page.

## Use it for

- Copying a link, command, ID or code that is shown beside the button.
- Confirming the copy in the button itself, with no toast.
- Your own trigger (an icon button, a row action) that needs the same Copied timing: `useCopyFeedback`.

## Use something else when

| Situation | Use |
| --- | --- |
| A copy icon on its own, in the app | The app's `CopyButton` (below). Plugins cannot import it; build one from `useCopyFeedback`, a ghost `icon-xs` [Button](button.md) and a status line |
| A Copy item in a menu | App: `copyToClipboardWithToast` from `@/lib/clipboard`. Plugin: `experimental_copyToClipboard` from `@omnyo/plugin-sdk/app` |
| A value people may only read and copy by hand | A `readOnly` [Text field](text-field.md) |
| Any other action | [Button](button.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `useCopyFeedback(copyText, resetMs = 1500)` | hook | Returns `{ copied: boolean, copy: (text: string) => Promise<boolean> }`. `copy` awaits `copyText(text)`. When that returns `true` it sets `copied`, restarts a `resetMs` timer that sets it back to `false`, and returns `true`. When it returns `false`, nothing changes and `copy` returns `false`. If `copyText` throws or rejects, `copy` rejects and `copied` stays as it was, so return `false` instead of throwing. `copied` does not reset when the text changes. The timer is cleared on unmount. |
| `CopyActionButton` | component (function, no ref) | A text Button that reads `idleLabel`, then `copiedLabel` for 1500 ms after a successful copy, followed by a screen-reader-only status line. |

### App-only parts

`apps/app/src/components/ui/copy-button.tsx` is not in `shared-ui` and is listed in [app parts](../app-parts.md). App code imports it from `@/components/ui/copy-button`. In a bundled plugin whose `tsconfig.json` maps `@/*` onto `packages/shared-ui/src`, the same path resolves to the shared module above. In `connect` and `omnyo-account` it points at the plugin's own folder and does not resolve.

| Export | Kind | Purpose |
| --- | --- | --- |
| `CopyButton` | component (`forwardRef<HTMLButtonElement>`) | A 20 px icon-only copy button. Copies through `useClipboardCopy` from `@/lib/clipboard`, so it shows the check for 2000 ms, ignores presses while it shows, and toasts "Failed to copy" on failure. |
| `CopyGlyph` | component | The copy icon that turns into a check. `aria-hidden`. |
| `CopyableInlineLabel` | component | Inline text that copies itself on click and on right-click (a one-item context menu). |

## Props

### `CopyActionButton`

Only these props exist. Nothing else reaches the Button: no `ref`, `disabled`, `onClick`, `data-*` or `aria-*` other than the label. It always renders `type="button"`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `text` | `string` | required | The text to copy. |
| `label` | `string` | required | The button's `aria-label`. It does not change when the text becomes Copied. Start it with the visible word, as in "Copy invite link". |
| `onCopyText` | `(text: string) => Promise<boolean> \| boolean` | required | Writes the text and says whether it worked. On `false` the button stays as it was and shows nothing. Don't let it throw: the button calls `void copy(text)`, so a rejection goes unhandled. |
| `idleLabel` | `string` | `"Copy"` | The visible text at rest. |
| `copiedLabel` | `string` | `"Copied"` | The visible text for 1500 ms after a copy, and what the status line announces. |
| `variant` | `ButtonProps["variant"]` | `"ghost"` | Any [Button](button.md) variant. |
| `size` | `ButtonProps["size"]` | `"sm"` | Any Button size. |
| `className` | `string` | | Merged after `text-muted-foreground` with `cn`, so `text-foreground` replaces the muted colour. |

Pass the writer for where you are:

- App: `onCopyText={(text) => copyToClipboard({ text })}` with `copyToClipboard` from `@/lib/clipboard` (it takes `{ text, html? }`, so wrap it). It writes through the desktop shell, then the Clipboard API, then `execCommand("copy")`.
- Plugin: `onCopyText={(text) => experimental_copyToClipboard({ text })}` from `@omnyo/plugin-sdk/app`.

### `useCopyFeedback`

| Argument | Type | Default | Effect |
| --- | --- | --- | --- |
| `copyText` | `(text: string) => Promise<boolean> \| boolean` | required | Writes the text. Its identity is a dependency of `copy`. |
| `resetMs` | `number` | `1500` | How long `copied` stays `true`. A second successful copy restarts it. |

### App `CopyButton`

Every native `button` attribute passes through except `type`, `onClick` and `title`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `text` | `string` | required | The text to copy. An empty `text` without `imageUrl` does nothing. |
| `label` | `string` | `"Copy to clipboard"` | `aria-label`. |
| `successMessage` | `string \| null` | `null` | A success toast. Off by default; the glyph confirms. |
| `errorMessage` | `string \| null` | `"Failed to copy"` | The failure toast. `null` turns it off. |
| `imageUrl` | `string` | | Copies the text and the image together; falls back to the text with the toast "Copied text; image could not be copied". |
| `iconClassName` | `string` | | Classes for both icons (default 12 px, `size-3`). |
| `className` | `string` | | Merged last with `cn`. |
| `ref` | `Ref<HTMLButtonElement>` | | Forwarded. |

`CopyGlyph` takes `copied: boolean`, `className?` (the wrapper) and `iconClassName?`. `CopyableInlineLabel` takes `text`, `label` (its `aria-label` and the menu item), `title?` (the hover text, default `text`), `successMessage?`, `errorMessage?` and `children?` (shown instead of `text`).

## Variants and sizes

`CopyActionButton` takes Button's variants and sizes; the catalog shows `ghost`, `soft` and `outline`.

| Variant | Where |
| --- | --- |
| `ghost` (default) | Beside a value |
| `soft` | At the end of a row, as the invite links in Team settings do (`TeamSettingsPage.tsx:911`) |
| `outline` | Floating over a code block |

| Size | Mouse | Touch | Text |
| --- | --- | --- | --- |
| `lg` | 36 px | 40 px | 13 px, 15 px on a phone |
| `default` | 28 px | 36 px | 13 px, 15 px on a phone |
| `sm` (default) | 24 px | 32 px | 13 px, 15 px on a phone |
| `xs` | 20 px | 36 px | 11 px |

The label is `text-muted-foreground` unless you pass a text colour. In a row, pass `className="text-foreground"`.

The app's `CopyButton` is 20 × 20 px (`size-5`) with 12 px icons and does not grow on touch. `CopyGlyph` stacks a Copy and a Check icon in one grid cell.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Rest | `idleLabel` in `text-muted-foreground` on the variant | |
| Hover, pressed, focus | Button's, by variant | See [Button](button.md) |
| Copied | `copiedLabel` for 1500 ms; the status line holds `copiedLabel` for the same time | `onCopyText` returned `true` |
| Failed | No change. Report the failure yourself (the account-pool plugin selects the text instead, `plugins/account-pool/app.tsx:1041`) | `onCopyText` returned `false` |
| Disabled, busy | Not supported | |

App parts: `CopyButton` is `text-muted-foreground`, `hover:text-foreground`, with no fill unless you pass one (`GitDiffCardHeader.tsx:222` adds `rounded-md hover:bg-state-hover`). `CopyGlyph` fades the Copy icon out and scales it to 90 % over `--motion-duration-fast`, and fades the Check in from 90 % over `--motion-duration-base` on `--motion-ease-snappy`; with reduced motion it only fades. `CopyableInlineLabel` hides its glyph until hover or keyboard focus, keeps it shown while copied, and always shows it on devices that cannot hover.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Moves to the button. The ring shows only for keyboard focus. |
| Return or Space | Copies the text. |

`CopyableInlineLabel` also copies from its right-click menu, which has one item named after `label`.

- The button is named by `label`, not by the visible Copy or Copied.
- `CopyActionButton` renders `<span role="status" className="sr-only">` after the button, so screen readers announce Copied. With `useCopyFeedback` and your own trigger, add the same status line yourself: `CopyGlyph` is hidden from screen readers.
- `CopyActionButton` returns two siblings and no ref, so it cannot sit inside a Radix `asChild` trigger such as a Tooltip.

## Touch and phones

`CopyActionButton` grows with its Button size (an `xs` copy button is 36 px on touch). The app's `CopyButton` stays 20 px. On a phone the label is 15 px. The mobile app (`apps/mobile`) cannot use either.

## Rules

- Do show the value beside the button, and name what is copied in `label`.
- Do confirm in place. Don't add a success toast to `CopyActionButton` or `CopyButton`.
- Do use `useCopyFeedback` for any trigger of your own instead of a `useState` and a `setTimeout`.
- Do announce the result when you build your own trigger: a `role="status"` line that reads Copied.
- `className` may place the button and swap the muted label for `text-foreground`. It must not change the Button's size or fill; pick `variant` and `size`.

## Tokens it uses

Those of [Button](button.md), plus `text-muted-foreground` (and `text-foreground` when you pass it). App parts: `text-muted-foreground`, `text-subtle-foreground`, `CONTROL_HOVER_TRANSITION`, `--motion-duration-fast`, `--motion-duration-base`, `--motion-ease-snappy`, `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`. See [Color](../foundations/color.md) and [Motion](../foundations/motion.md).

## Hand-written versions to replace

Family [`copy-buttons`](../migration/copy-buttons.md). Recognise them by a `copied` (or `copyState`) `useState`, a `setTimeout` that resets it after 1500, 1800 or 2000 ms, and an icon or label that swaps on it. Regex: `setCopied\w*\(true\)|(?:name|icon)=\{\s*\w*[cC]op(?:ied|yState)[^}]*\?\s*"Check"`. On 17 December 2026 it matches 16 lines in 12 files. Three of those are not hand-written copies: the owners themselves (`useCopyFeedback` at `packages/shared-ui/src/components/ui/copy-button.tsx:24` and `useClipboardCopy` at `apps/app/src/lib/clipboard.ts:285`) and the account-pool icon at `plugins/account-pool/app.tsx:1099`, which already uses `useCopyFeedback`. It misses `CopyDraftButton`, `surface-card.tsx` and `ThreadDetailHeader.tsx`, which the table lists by hand.

| Site | What it does |
| --- | --- |
| `plugins/connect/app.tsx:412` | `QuietCopyButton`: the same ghost `sm` Copy/Copied button and 1500 ms timer, without the status line |
| `plugins/connect/app.tsx:392` | Copy with a "manual" fallback state and icon swap |
| `plugins/monaco-editor/components/FileToolbar.tsx:177` | `setCopied(true)` and a 1500 ms timer; `title` swaps to Copied |
| `plugins/docs/app.tsx:1115`, `:1219` | Copied state, 1500 ms, icon swap on a resource action |
| `plugins/inline-vis/app.tsx:220` | Raw icon button, `navigator.clipboard` directly, `title` swap |
| `plugins/team-chat/app/ChannelTimeline.tsx:875` | `setCopiedLink` with its own 1500 ms timer and a Link to Check swap |
| `plugins/automations/workflow-draft-reader.tsx:92` | `CopyDraftButton`: idle, copied, failed states, 1800 ms |
| `plugins/plugin-api-docs/src/surface-card.tsx:277` | `copyState` with copying, copied, failed, reset after 2000 ms |
| `standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx:538` | Copied phase, 1800 ms, writes without checking the result |
| `apps/app/src/components/dialogs/AddMachineDialog.tsx:667`, `ProviderCliInstallLogDialog.tsx:108` | `useClipboardCopy` with an icon and label swap inside a Button |
| `apps/app/src/components/tools/PluginDetail.tsx:145` | `useClipboardCopy` driving a `ResourceActionButton` icon |
| `apps/app/src/views/thread-detail/ThreadDetailHeader.tsx:587` | Raw 20 px icon button that copies with a toast and no in-place confirmation |
| `apps/app/src/components/ui/copy-button.tsx:68` | The app's own `CopyButton`, 2000 ms instead of 1500 ms (listed in the catalog's former migration list) |

Leave alone: `plugins/account-pool/app.tsx:1041`, which already uses `useCopyFeedback` and adds a select-the-text fallback.

## Example

```tsx
import { CopyActionButton } from "@omnyo/shared-ui/copy-button";
import { copyToClipboard } from "@/lib/clipboard";

export function InviteLink({ url }: { url: string }) {
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">{url}</code>
      <CopyActionButton
        text={url}
        label="Copy invite link"
        variant="soft"
        size="xs"
        className="text-foreground"
        onCopyText={(text) => copyToClipboard({ text })}
      />
    </div>
  );
}
```

Your own icon trigger, in a plugin:

```tsx
const { copied, copy } = useCopyFeedback((text) => experimental_copyToClipboard({ text }));

<Button type="button" variant="ghost" size="icon-xs" aria-label="Copy branch name"
  className="text-muted-foreground" onClick={() => void copy(branch)}>
  <Icon name={copied ? "Check" : "Copy"} aria-hidden="true" />
</Button>
<span role="status" className="sr-only">{copied ? "Copied" : null}</span>
```

## Open questions

- There are two timings: the shared `useCopyFeedback` resets after 1500 ms (`copy-button.tsx:7`), the app's `useClipboardCopy` behind `CopyButton` after 2000 ms (`apps/app/src/lib/clipboard.ts:271`), and hand-written copies use 1500, 1800 or 2000 ms. **Until decided:** a site you move onto `CopyActionButton` or `useCopyFeedback` takes the hook's 1500 ms, as [migration/copy-buttons.md](../migration/copy-buttons.md) says; leave the app's `CopyButton` at 2000 ms.
- DESIGN.md says "Copying text: `CopyButton`", which is the app-only icon button; plugins cannot import `CopyButton` or `CopyGlyph`. **Until decided:** the app uses `CopyButton`; leave existing icon-only copy buttons in plugins until `CopyIconButton` and `CopyGlyph` exist in shared-ui ([Build first](../migration/copy-buttons.md#build-first)), and build a new one from `useCopyFeedback`, a ghost `icon-xs` [Button](button.md) and a status line.
- The app's `CopyButton` is a raw 20 px `button` with no touch size and no `FOCUS_RING_CLASS` (`apps/app/src/components/ui/copy-button.tsx:96`), so it stays 20 px on a phone and falls back to the app's base `:focus-visible` ring (full-strength `--ring`, 1 px off) instead of the shared one (80 %, 2 px off). **Until decided:** use it as it is; don't add size or focus classes through `className`.
- `CopyActionButton` takes only its eight props and forwards no ref (`copy-button.tsx:37-55`), so it cannot be disabled or be a Tooltip trigger. **Until decided:** where you need `disabled`, a ref or a Tooltip, build the trigger from `useCopyFeedback`, a `Button` and a `role="status"` line.
