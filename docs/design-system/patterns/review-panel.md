# Compact review panel

Review changes one by one in a narrow side panel.

| | |
| --- | --- |
| Family | Pattern |
| Components | [Button](../components/button.md), [Icon](../components/icon.md), [List row](../components/list-row.md), [Notice](../components/notice.md), [Status row](../components/status-row.md) (`StatusBadge`) |
| App import | `@omnyo/shared-ui/button`, `icon`, `list-row`, `notice`, `status-row` |
| Plugin import | The same modules under `@/components/ui/<module>`; each has a registry item in [`packages/plugin-registry/r`](../../../packages/plugin-registry/r) |
| Example | [`examples/review-panel.tsx`](../../../apps/app/.ladle/catalog/examples/review-panel.tsx) (122 lines, `ReviewPanelExample`) |
| Catalog | Patterns → Review panel in Ladle's sidebar (the story file's title is `patterns/Review panel`; the manifest's title is "Compact review panel"), story `patterns--review-panel--overview`, page [`review-panel.stories.tsx`](../../../apps/app/.ladle/catalog/review-panel.stories.tsx) |
| Tests | No test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A compact panel: a header with the progress and Previous and Next, a notice
when files did not load, the list of files, and a footer with Request changes
and Approve. Deciding a file moves on to the next one that needs review.

## Use it for

- Going through a set of changes one at a time in a side panel, such as the
  files a chat changed.
- Deciding on each item, with one main action and one other.

## Use something else when

| You need | Use |
| --- | --- |
| To search a list and pick one item | [List panel](list-panel.md) |
| One question that must be answered before going on | [Confirmation](../components/confirm-delete-dialog.md) |
| A few items, each with its own status and actions in the row | [Status row](../components/status-row.md) |

The first two come from the catalog page's guide.

## Anatomy

| # | Part | Component and props in the example |
| --- | --- | --- |
| 1 | Frame | A `div` with `flex max-h-96 w-full max-w-90 flex-col overflow-hidden rounded-2xl border border-border bg-background` (at most 384 px tall and 360 px wide). In real code use `Card variant="flat" className="flex max-h-96 w-full max-w-90 flex-col overflow-hidden"`: it draws the same 16 px corner, border and fill (`card.tsx:9`, `:15`; `--card` equals the canvas in every palette). |
| 2 | Header | A `header` with `flex shrink-0 items-center gap-1 border-b border-border py-1.5 pr-1.5 pl-3` |
| 2a | Title | `h2` "Changes" with `min-w-0 flex-1 truncate text-sm font-medium` |
| 2b | Progress | A `span` "{reviewed} of {total} reviewed" with `text-xs text-muted-foreground tabular-nums` |
| 2c | Previous and Next | `Button variant="ghost" size="icon-sm"` with `aria-label` "Previous file" and "Next file", and `Icon` `ChevronLeft` and `ChevronRight` |
| 3 | Notice, only when a file failed | `Notice tone="error"` with `heading` "{n} file did not load." or "{n} files did not load.", `actions` = `Button variant="outline" size="xs"` Retry, body "You can still approve or request changes.", and `className="m-2 mb-0"`. The example sets no `role`; in real code pass `role="status"`, because the failure appears on its own, not after something the person did ([Notice](../components/notice.md#keyboard-and-screen-readers)). |
| 4 | List | A `div` with `ref` and `min-h-0 flex-1 overflow-y-auto p-1`. Only this part scrolls. |
| 4a | File row | `ListRow` with `selected={index === current}` and `onClick` that makes it current. Inside: a `span` with `flex min-w-0 flex-1` holding the folder (`truncate text-muted-foreground`) and the file name (`max-w-full shrink-0 truncate`), then a `StatusBadge` when the file has a verdict or failed. |
| 5 | Footer | A `footer` with `flex shrink-0 justify-end gap-2 border-t border-border p-2`: `Button variant="outline"` "Request changes", then `Button` (default) "Approve" |

Badges:

| File | `StatusBadge` |
| --- | --- |
| Approved | `tone="success"`, "Approved" |
| Changes requested | `tone="warning"`, "Changes" |
| Did not load, no verdict yet | `tone="error"`, "Not loaded" |
| Undecided | None |

A verdict replaces "Not loaded".

The example's props:

| Prop | Type | What it does |
| --- | --- | --- |
| `files` | `readonly { path: string; failed?: boolean }[]` | The files, in order. `path` is also the key and the verdict's key. |
| `onRetry` | `() => void` | Called by the notice's Retry |

The example's handlers:

| Handler | What it does |
| --- | --- |
| `show(index)` | Makes `index` current, wrapping past either end, then on the next animation frame scrolls the `[aria-current=true]` row into view with `block: "nearest"` |
| `decide(verdict)` | Records the verdict for the current file, then shows the first later file that has none; if there is none, the current file stays |
| `retry()` | Focuses the current row, then calls `onRetry`. The comment marks it as an INVARIANT: the notice and its Retry go away, so focus moves first. |

## Sizes

| Part | Mouse | Tablet | Phone | Source |
| --- | --- | --- | --- | --- |
| Previous and Next (`icon-sm`) | 24 px | 32 px | 32 px | `Button` |
| Approve and Request changes (default size) | 28 px | 36 px | 36 px | `Button` |
| File row | 28 px | 36 px | 40 px | `ListRow` |
| Badge | 20 px | 20 px | 20 px | `StatusBadge` `h-5` |
| Retry in the notice (`outline`, `xs`) | 20 px | 28 px drawn, 36 px hit area | Same as Tablet | `Button` `xs`, which `Notice` redraws at 28 px with a 36 px `before:` hit area on touch |

## States

| State | When | What shows |
| --- | --- | --- |
| Ready | Every file loaded | No notice. The catalog's "When every file loads" section. |
| Error | One or more files have `failed` | The error `Notice` above the list with Retry. Failed files stay in the list, marked "Not loaded", and can still be decided. |
| Loading | Not shown | The example has no loading state. |
| Empty | Not shown | The example has no empty state; see Open questions. |
| Long content | Long paths, many files | The folder cuts first and the file name stays; a name too long for the row cuts at its end. The list scrolls between the header and footer, which stay put. The catalog uses 30 files and one 60-character file name. |
| Phone | The catalog's Side panel or Phone device | The panel draws at 360 px. Rows reach 40 px on a phone and the buttons their touch sizes. |
| All decided | Every file has a verdict | The progress reads "{total} of {total} reviewed". Approve and Request changes still work and replace the verdict on the current file. |

## Keyboard and screen readers

| Key or action | What happens | Where it comes from |
| --- | --- | --- |
| Tab | Previous, Next, Retry, each file, then Request changes and Approve | DOM order |
| Return or Space on a file | Makes it the current file | `ListRow` is a `button type="button"` |
| Previous and Next | Move the current file, wrapping from the last file to the first and back, and scroll it into view. Focus stays on the button. | `show` |
| Approve and Request changes | Decide the current file and move on to the next later file that needs review. Focus stays on the button, so Return decides the next file. | `decide` |
| Retry | Loads the files again and moves focus to the current file | `retry` |

Screen readers hear:

- The heading "Changes", then the progress as plain text.
- The current file with `aria-current="true"`, set by `ListRow` from `selected`.
- Each row's name as the folder, the file name and the badge text.
- The notice as a section with no role in the example, so the failure is not
  announced when it appears. With `role="status"` (see Anatomy) it is.

## Touch and phones

- Previous and Next stay 32 px on touch, below the 36 px of the footer buttons.
- The notice's Retry draws at 28 px on touch with a 36 px hit area, so it stays
  on the text line.
- The footer holds both actions on one row at 360 px.

## Rules

1. Keep the order: header, notice, list, footer. The header and footer do not
   shrink (`shrink-0`); only the list scrolls.
2. Approve is the only filled button and comes last. Request changes is
   `outline`, before it.
3. After a decision, move on to the next file that needs review, and keep focus
   on the button that was pressed.
4. A file that did not load stays in the list and can still be decided. One
   notice above the list counts them and offers Retry.
5. Show a path as its folder, muted and cut first, then the file name.
6. Count progress as "{reviewed} of {total} reviewed" with `tabular-nums`.

## Tokens

`max-h-96` (384 px), `max-w-90` (360 px), `rounded-2xl`, `border-border`,
`bg-background`, `py-1.5 pr-1.5 pl-3` in the header, `p-1` around the list,
`p-2 gap-2` in the footer, `m-2 mb-0` around the notice, and through the
components: `StatusBadge` `success` (`bg-state-hover text-muted-foreground`),
`warning` (`bg-status-needs-you/16 text-status-needs-you-text`), `error`
(`bg-destructive/10 text-destructive-text`); `Notice` `error`
(`border-destructive/25 bg-destructive/8`); `ListRow` `bg-state-active` for the
current file.

## Real screens

No screen follows the pattern yet.

| Screen | Status | Notes |
| --- | --- | --- |
| [`apps/app/src/components/thread/WorkspaceChangesList.tsx`](../../../apps/app/src/components/thread/WorkspaceChangesList.tsx) | Should follow, for its rows | The files a chat changed. Each row is a hand-written `button` at line 72 with `rounded px-1 … hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`. It opens a file; it has no verdicts. |
| [`plugins/git/FileRow.tsx`](../../../plugins/git/FileRow.tsx) | Should follow, for its rows | A hand-written row `button` at line 24 with `rounded-md px-2 py-1 text-left text-xs hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none`. It shows the file name before the folder, the other way round from the pattern. |
| [`apps/app/src/components/git-diff/DiffReview.tsx`](../../../apps/app/src/components/git-diff/DiffReview.tsx) | Decide first | Review notes on lines of a diff, not a verdict per file. Its own `field` and `control` class strings (lines 65 and 68) set `pointer-coarse:min-h-11`. |

## Hand-written versions to replace

The rows above belong to the [List rows](../migration/list-rows.md) family.
The notice belongs to [Notices](../migration/notices.md). The pattern has no
family of its own.

## Example

The full code is
[`apps/app/.ladle/catalog/examples/review-panel.tsx`](../../../apps/app/.ladle/catalog/examples/review-panel.tsx).
Its shape:

```tsx
<div className="flex max-h-96 w-full max-w-90 flex-col overflow-hidden rounded-2xl border border-border bg-background">
  <header className="flex shrink-0 items-center gap-1 border-b border-border py-1.5 pr-1.5 pl-3">
    <h2 className="min-w-0 flex-1 truncate text-sm font-medium">Changes</h2>
    <span className="text-xs text-muted-foreground tabular-nums">{reviewed} of {files.length} reviewed</span>
    <Button variant="ghost" size="icon-sm" aria-label="Previous file" onClick={() => show(current - 1)}>…</Button>
    <Button variant="ghost" size="icon-sm" aria-label="Next file" onClick={() => show(current + 1)}>…</Button>
  </header>
  {failed === 0 ? null : (
    <Notice tone="error" heading={`${failed} files did not load.`}
      actions={<Button variant="outline" size="xs" onClick={retry}>Retry</Button>}
      className="m-2 mb-0">You can still approve or request changes.</Notice>
  )}
  <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1">
    <ListRow selected={index === current} onClick={() => setCurrent(index)}>…</ListRow>
  </div>
  <footer className="flex shrink-0 justify-end gap-2 border-t border-border p-2">
    <Button variant="outline" onClick={() => decide("changes")}>Request changes</Button>
    <Button onClick={() => decide("approved")}>Approve</Button>
  </footer>
</div>
```

## Open questions

- **No loading or empty state, and an empty list throws.** With an empty
  `files`, `show` sets the current index to `NaN` (`% 0`) and `decide` reads
  `files[0].path` and throws (`examples/review-panel.tsx`). **Until decided:**
  render the panel only when `files` has at least one file; show
  `EmptyState` in its place when there are none, and skeletons in
  `DelayedLoading` while the files load, as [List panel](list-panel.md) does.
- **`decide` only looks forward.** A file left undecided before the current one
  is never reached, though the catalog says a decision moves "to the next one
  that needs review". **Until decided:** search forward from the current file,
  then wrap to the first, as `show` already wraps; stay put only when every
  file has a verdict.
- **"Changes" uses the `warning` tone**, which `DESIGN.md` keeps for work
  waiting on the owner. **Until decided:** keep `StatusBadge tone="warning"`
  "Changes", as the example does.
- **Previous and Next are 32 px on touch** (`icon-sm`), below the 36 px of the
  footer buttons. **Until decided:** keep `size="icon-sm"` as the example does
  and set no height.
