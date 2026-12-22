# omnyo-plugin-inline-vis

Builtin plugin that shows interactive controls, HTML pages and Markdown documents inside assistant
messages. It fills two slots: the assistant **message directive** slot
(`app.slots.messageDirective`) and the **code fence renderer** slot
(`app.slots.experimental_codeFenceRenderer`).

## Native controls

A closed `omnyo-ui` JSON fence renders native React controls, comparisons,
tables and previews. See [the format and examples](skills/inline-vis/SKILL.md#interactive-replies).
The agent validator and renderer share the same strict schema. HTML frames
have no access to the controls, storage or composer.

The plugin remembers up to 64 sets of values for this device, scoped to
project, chat, message, fence index and panel ID. Reset restores the original
settings. Only a click adds a snapshot to the matching thread composer.
Updating it requires another click. A changed line is left intact and a new
selection can be appended. The host still owns submission.

## Fenced block

A fenced code block with the language `inline-vis` holds the HTML page itself:

````text
```inline-vis
<div style="display:flex;gap:12px">…</div>
```
````

Omnyo mounts the plugin's component once for the fence and keeps it for the whole
stream. The component renders by fence status:

- `streaming`: one quiet "Writing visualization…" status line. The component
  does no per-token work.
- `closed`: the page in the frame described below. The status line stays until
  the page reports its height, so the reply changes height once. A button that
  appears on hover shows or hides Omnyo's normal code block below the frame.
- `unclosed`, or a fence whose body is empty: Omnyo's normal code block.
- A body over 65,536 characters (`MAX_FENCE_CHARACTERS`): Omnyo's normal code
  block with a one-line note.

The page needs no file and no RPC. It has no base URL of its own, so it cannot
reference workspace files by relative path. A page that contains three
backticks needs a four-backtick fence.

## Directive

```text
::inline-vis{file="demo.html"}
::inline-vis{file="notes.md"}
```

The omitted `source` defaults to `workspace`; `source="workspace"` is equivalent.
For a read-only artifact in the current thread's storage directory, use:

```text
::inline-vis{source="thread-storage" file="reports/result.html"}
```

Set an optional height in pixels with `height`, a whole number from 80 through
2000:

```text
::inline-vis{file="demo.html" height="480"}
```

For an HTML file, `height` caps the frame, and a taller page scrolls inside
it. Without it the frame fits the page, up to 70% of the viewport height.
For a Markdown file, `height` is the
height of the card's preview, 256px by default; a longer document expands in
place. Both previews remain within 70% of the viewport height, including in
landscape.

Omnyo replaces the directive with this plugin's React component, which:

1. Validates the untrusted `source`, `file`, and `height` attributes.
2. Calls the plugin RPC `preparePreview` with the message `threadId`, source,
   and file path. The RPC validates the target and returns the file's text.
   For HTML it also returns the URL of the served file and the SHA-256 of the
   text.
3. Shows loading and error states on the first read. An HTML file reserves
   its remembered height, or its `height` or 224px, while it loads; a Markdown file shows its card with a skeleton.
   The last eight successful results are retained in memory by thread,
   message, source, and path. Remounts revalidate without discarding them on
   temporary read failures. A confirmed missing file clears its cached result
   and shows an error.
4. Renders HTML files in the frame described below, with the served file's URL
   as the base URL and its origin allowed by the frame's policy, so relative
   sibling assets load when they are not embedded (the `embedAssets` setting,
   on by default, inlines them as `data:` URLs). A button that appears on
   hover opens the source file in Omnyo's sidebar viewer, from the workspace or
   the thread's storage directory. The button is a link to the rendered page:
   Cmd-click, Ctrl-click, or middle-click opens it in a browser tab (the
   default browser in desktop Omnyo).
5. Renders Markdown files with Omnyo's Markdown renderer inside a card. HTML is
   sanitized by the shared renderer. The card header keeps the file name visible
   on narrow screens, shows the full path on hover, copies the Markdown source,
   and opens the file in the sidebar
   viewer. A document more than 64px taller than the preview height is
   clamped to it, with a fade and a "Show more" control that expands the
   document in place. An expanded document scrolls inside a focusable reader
   capped at 70% of the viewport height. Wide tables have readable headers and
   their own focusable horizontal scroll area. Arrow keys and Page Down scroll
   the focused area. An expanded document
   stays expanded when its message is rendered again in the same session.
   Markdown links and images resolve
   relative to the document's directory in the selected source. For
   `::inline-vis{source="thread-storage" file="reports/report.md"}`,
   `[Notes](notes.md)` and `![Chart](chart.svg)` refer to files under
   `reports/` in that thread's storage. The same rule applies to workspace
   reports.

## The HTML frame

Both forms render HTML the same way: `frame.ts` builds the document,
`frame-runtime.ts` schedules frames and routes their messages, `theme.ts`
watches the app theme, and `HtmlFrame` in `app.tsx` puts them together.

- **Document.** The iframe is fed by `srcdoc`. `frameDocument` puts a
  doctype, the Content-Security-Policy, an optional `<base>`, the theme
  stylesheet and a small bootstrap before the page, so the policy precedes
  every page script without parsing the page. A page's own doctype and
  `<html>`/`<head>` tags still work: the parser ignores the extra doctype and
  head and merges `<html>` attributes. Pages always render in standards mode.
- **Sandbox and policy.** The sandbox is `allow-scripts` without
  `allow-same-origin`, so the page keeps an opaque origin and cannot reach the
  Omnyo page, its cookies or its storage. The policy is HTTPS read-only:
  inline and `data:` scripts and styles, `blob:` scripts, `data:`/`blob:`
  images, fonts and media, and `https:` scripts, styles, images, fonts and
  media load; `fetch`, XHR, WebSockets, plain `http:`, nested frames, `<base>`
  changes and form submission are blocked. A directive preview also allows its
  own server origin for sibling assets. The policy stops background requests,
  not every outbound one: an `https:` image or script URL, or the page
  navigating its own frame, can still carry data to a server. Pages see only
  what the agent wrote into them, never Omnyo's data.
- **Theme.** Omnyo's active tokens become CSS custom properties on `:root`
  (`FRAME_THEME_TOKENS`), plus `--chart-2` … `--chart-6`, a fixed light/dark
  categorical palette after the accent. One shared watcher reads the tokens;
  on a theme or light/dark change the host posts them and the bootstrap swaps
  the stylesheet without a reload. Pages use the system font stacks the app
  uses, so no font data is copied into frames.
- **Lazy mount and unloading.** One `IntersectionObserver` per scroll
  container (`rootMargin` one container height above and below) mounts a frame
  only as it nears the viewport. Frames that leave that band stay loaded up
  to an idle budget (6, or 2 on touch screens); beyond it, the least recently
  seen frame is unloaded and its box keeps its height, so the chat does not
  move. Visible frames are never unloaded. Unloaded rows contain no iframe, so
  Omnyo's history windowing can collapse them too.
- **Height.** The bootstrap reports the content height (`scrollHeight` when
  the page overflows, otherwise the root's box height) only when it changes.
  When the frame is resized and the content grows by exactly the same amount
  twice in a row, the page is tracking the frame's own height (`100vh` and
  similar), so the bootstrap stops reporting until the content changes for
  another reason. A single matching step is still reported, so real growth
  that lands with a resize is not lost. Fractional heights are rounded up the
  same way whether or not the page overflows, so a page does not settle 1px
  off. Each report carries the page's width: the bootstrap does not measure
  while the frame has no width yet, and the host ignores a report measured at
  a width other than the frame's, so a frame is never shown at a height it
  had only before layout.
  The host writes the height straight to the box style, from 80 to 2000
  pixels and capped at 70% of the viewport; a taller page scrolls inside the
  frame. Reported heights are remembered per page (content hash for a file,
  message and fence index for a fenced block) in
  `omnyo.inline-vis.frame-heights.v1`, written at most once a second and on
  `pagehide`, so a remounted frame starts at its final size and shows at once.
- **First paint.** Each load renders the page hidden at 224px until it
  reports its height, then shows it at that height in one step. The box
  meanwhile keeps the remembered height, or reserves 224px (a fenced block
  that streamed in this view shows its "Writing visualization…" line instead),
  so the chat does not move. Measuring every load at the same frame height
  keeps a page tied to the frame's height from growing on each remount. A page
  that never reports is shown 400ms after load, at its remembered height or
  224px; a later report still resizes it.
- **Messages.** One `message` listener serves every frame, routed by the
  frame's window. Wheel input inside a page is forwarded to the chat scroller
  only while the pointer is over the frame, so a page cannot fake scrolling;
  touch input is forwarded as reported. When the reader clicks an `http` or `https` link, the host opens
  it in a new tab only if the frame has focus and the click is a user
  activation. Anchor links move within the page.
- Preview controls have 44px touch targets and remain available on touch screens.

## Agent contract

While the plugin is enabled, `api.agents.configure` gives every agent a short
instruction (`INLINE_VIS_AGENT_INSTRUCTIONS` in `server.ts`), the `inline-vis`
skill and the `inline_vis_validate` tool. A disabled plugin tells agents
nothing. The tool runs `validate.ts` over a draft and reports, by line,
unclosed or empty fences, the size limit, blocked requests, storage, frames,
dialogs and pop-ups, plain-http and sibling-file references, unbalanced
`<script>` tags (a fence that closed early), viewport-based heights and
invalid directive attributes.

## Backend security

`preparePreview` narrows `unknown` input immediately (rejects unknown keys and
source values). Workspace previews load the thread with
`include: "environment"` and require its live `path` and `hostId`. Thread
storage previews use `api.sdk.threads.storageLocation` instead and do not resolve
the workspace. Both sources confine the relative `.html`, `.htm`, `.md`, or
`.markdown` path under the returned root and read it through `api.sdk.files`
(host-routed). Absolute paths, traversal, unsupported extensions, missing files,
non-UTF-8 content, and files over 5 MiB are rejected. HTML previews render the
validated content returned by the RPC and use Omnyo's existing confined worktree
or thread-storage route for relative assets and for opening the page in a
browser tab. Markdown previews render the validated content returned by the
RPC.

It ships with Omnyo and is reconciled through the builtin plugin lifecycle. Ask
the agent to show a page with either form (see the bundled `inline-vis`
skill).

## Tests

```bash
pnpm exec turbo run test typecheck lint --filter=omnyo-plugin-inline-vis
```
