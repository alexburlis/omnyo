See an agent's chart, mockup, demo, report, or Markdown document in the conversation without opening a side panel. The agent either writes a small HTML page directly in its reply, or writes an HTML or Markdown file to the workspace or the thread's storage directory. The plugin shows the page inside the assistant message.

## What you get

- An HTML page shown as part of the reply: no card and no title bar, on the thread's own background, fitted to its content within 70% of the viewport height.
- The page in your theme. It gets Omnyo's colours, radius, shadows, and font as CSS variables, and follows a theme or light/dark change live without reloading.
- For a page from a file, a button that appears on hover and opens the file in Omnyo's sidebar viewer. Cmd-click, Ctrl-click, or middle-click it to open the rendered page in a browser tab instead.
- For a page written in the reply, a button that appears on hover and shows or hides the HTML source below the page.
- A formatted Markdown document in a card that keeps its file name visible on narrow screens, with 44px controls to copy the Markdown and open the file in the sidebar. A long document shows a preview and expands in place with "Show more". The expanded reader and wide tables scroll with touch or keyboard.
- A clear inline error when a file is missing, too large, or unsupported.

## How it works

There are two ways for the agent to show a page.

A fenced code block with the language `inline-vis` holds the HTML page itself. Nothing is written to disk. While the reply is still streaming, the block shows a short status line. The page appears when the closing fence arrives. If the reply ends before the fence closes, Omnyo shows its normal code block.

```inline-vis
<div style="display:flex;gap:12px">…</div>
```

A message directive names a source-relative `.html`, `.htm`, `.md`, or `.markdown` file. Omitting `source` defaults to the workspace, and explicit `source="workspace"` is equivalent:

```text
::inline-vis{file="charts/out.html"}
::inline-vis{file="charts/out.html" height="480"}
::inline-vis{file="reports/summary.md"}
::inline-vis{source="thread-storage" file="reports/result.html"}
```

For a directive, the plugin checks the path, confirms the file exists in the selected source, and reads its text. Files must be UTF-8 text with a maximum size of 5 MiB. Relative assets next to an HTML file load as usual. A page written in a fenced block has no sibling files.

An HTML frame fits its page: the page reports its content height and the frame follows it, from 80 to 2000 pixels. A `height` on the directive caps the frame, and a taller page then scrolls inside it. A Markdown card uses `height` for its preview, 256px by default. Both previews stay within 70% of the viewport height, including in landscape; expanded Markdown scrolls inside the card. Wheel and touch input over an HTML frame count as the reader scrolling the chat, so scrolling up over a frame leaves the bottom instead of snapping back.

HTML runs in a sandboxed iframe with an opaque origin. Scripts in the page cannot read the Omnyo page, its cookies, or its storage. The page can load scripts, styles, images, fonts and media from `https://` addresses, but cannot make network requests (fetch, WebSockets), load plain `http://` resources, embed other pages, open windows or submit forms. An `https://` image or script address can still carry data to a server, so a page only ever holds what the agent wrote into it. When the reader clicks a link to another site, the app opens it in a new tab. Markdown uses Omnyo's renderer with sanitized HTML support.

Long chats stay light: a page loads only as it scrolls near the screen, and pages far out of view are unloaded once more than a few are idle. An unloaded page keeps its space and reloads at the same size when you scroll back, so the chat never jumps; in-page state such as a sort order starts over. A page that has been shown before opens at its final size at once; a new page appears in one step after the "Writing visualization…" line.

## For agents

While the plugin is on, agents get a short instruction, the bundled `inline-vis` skill and an `inline_vis_validate` tool. The skill teaches when to use a fenced block and when to use the directive, how to lay a page out so it reads as part of the reply, and which theme variables to style with. The tool checks a draft for blocks that would not render or would break in the frame, such as an unclosed fence or a blocked request. When the plugin is off, agents are not told about it. No account or external service is required.

## Credits

Maintained and extended by Omnyo, based on the [inline-vis plugin in bb](https://github.com/get-bb/bb/tree/main/plugins/inline-vis). Thank you to Michael Yong and the bb contributors for the original work. The upstream code is [MIT licensed](https://github.com/get-bb/bb/blob/main/LICENSE), copyright (c) 2026 Michael Yong.
