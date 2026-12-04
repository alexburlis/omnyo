See an agent's chart, mockup, demo, report, or Markdown document in the conversation without opening a side panel. The agent either writes a small HTML page directly in its reply, or writes an HTML or Markdown file to the workspace or the thread's storage directory, and the plugin shows it inside the assistant message.

## What you get

- An HTML page shown as part of the reply, on the thread's own background, fitted to its content within 70% of the viewport height.
- The page in your theme: Omnyo's colours, radius, shadows, and font arrive as CSS variables and follow a theme or light/dark change live, without a reload.
- A button on hover that opens a page's file in Omnyo's sidebar viewer (Cmd-click, Ctrl-click, or middle-click opens the rendered page in a browser tab), or shows the HTML source of a page written in the reply.
- A Markdown document in a card with its file name, 44px controls to copy it or open it in the sidebar, and a preview that expands in place with "Show more". The reader and wide tables scroll with touch or keyboard.
- A clear inline error when a file is missing, too large, or unsupported.

## How it works

A fenced code block with the language `inline-vis` holds the HTML page itself, and nothing is written to disk. While the reply streams, the block shows a short status line; the page appears when the closing fence arrives. If the reply ends before the fence closes, Omnyo shows its normal code block.

```inline-vis
<div style="display:flex;gap:12px">…</div>
```

A message directive names a `.html`, `.htm`, `.md`, or `.markdown` file relative to the workspace (the default) or the thread's storage:

```text
::inline-vis{file="charts/out.html" height="480"}
::inline-vis{source="thread-storage" file="reports/summary.md"}
```

The plugin checks the path and reads the file, which must be UTF-8 text of at most 5 MiB. Relative assets next to an HTML file load as usual; a fenced page has no sibling files.

An HTML frame follows its page's content height, from 80 to 2000 pixels. A directive's `height` caps the frame, and a taller page scrolls inside it. A Markdown card uses `height` for its preview, 256px by default. Both stay within 70% of the viewport height. Wheel and touch input over a frame counts as scrolling the chat, so scrolling up leaves the bottom instead of snapping back.

HTML runs in a sandboxed iframe with an opaque origin, so its scripts cannot read the Omnyo page, its cookies, or its storage. A page can load scripts, styles, images, fonts and media from `https://` addresses, but cannot make network requests (fetch, WebSockets), load plain `http://` resources, embed other pages, open windows or submit forms. An `https://` address can still carry data to a server, so a page only ever holds what the agent wrote into it. Links to other sites open in a new tab. Markdown uses Omnyo's renderer with sanitized HTML.

Long chats stay light: a page loads only as it nears the screen, and pages far out of view unload once more than a few are idle. An unloaded page keeps its space and reloads at the same size, so the chat never jumps; in-page state such as a sort order starts over. A page shown before opens at its final size at once.

## For agents

While the plugin is on, agents get a short instruction, the bundled `inline-vis` skill and an `inline_vis_validate` tool. The skill covers when to use a block or a directive, layout, and theme variables. The tool flags drafts that would not render or would break in the frame, such as an unclosed fence or a blocked request. When the plugin is off, agents are not told about it. No account or external service is required.

## Credits

Maintained and extended by Omnyo, based on the [inline-vis plugin in bb](https://github.com/get-bb/bb/tree/main/plugins/inline-vis). Thank you to Michael Yong and the bb contributors for the original work. The upstream code is [MIT licensed](https://github.com/get-bb/bb/blob/main/LICENSE), copyright (c) 2026 Michael Yong.
