# Omnyo Customizer

Choose **Customize Omnyo** in the sidebar or command palette. To add a shortcut, open **Settings → Keyboard** and search for **Customize Omnyo**. The command starts without a shortcut.

In **Pick** mode, hover any element to inspect its role, label, and dimensions. Press `↑`/`↓` (or `[`/`]`) to expand to a parent container or narrow back down. Hold `⌥` (`Alt`) to click through and open menus or popovers before picking elements inside them. Press **Escape** to return to your draft (or close Customizer when no elements are picked).

In **Review** mode, the page stays fully interactive. Drag the panel header to move it out of the way, and double-click the header to reset it to the bottom-right corner. Hovering or focusing a comment row highlights its matching numbered outline on the page. Switching routes keeps your draft intact so you can collect changes across pages.

Paste screenshots into a comment or use **+** to choose PNG, JPEG, WebP or GIF files. Click a thumbnail to enlarge it, or use its **×** to remove it. Automatic capture omits private controls and editable content (a text field can show its placeholder, never its value). If capture fails, sending is still allowed using the DOM snapshot—paste an image if helpful.

Choose the chat folder with the searchable picker below the editor (worktrees and scratch folders fold under **Worktrees & other folders**). Use the model picker beside it for the provider, model and reasoning level. Click **Set default** to save the current folder and model directly, or edit them in **Settings → Plugins → Omnyo Customizer → Chat defaults**.

Send starts one chat in the selected folder with the numbered comments, images and diagnostic snapshot references. Outside Omnyo’s source, the request asks the agent to use settings, a theme or a plugin. Customizer itself never opens a pull request.

Before reloading or closing the window, use **Download draft** to save comments, images and diagnostic snapshots in a private JSON file. Each diagnostic snapshot records element attributes, layout, computed styles, surrounding elements, the React component stack and recent page diagnostics. It excludes form values, editable text and the Customizer panel.

The CLI supports `omnyo self-improvement config --json`, `omnyo self-improvement targets --json`, `omnyo self-improvement configure '{"environmentId":"<env_id>","providerId":"<provider_id>","model":"<model_id>","reasoningLevel":"medium"}'`, `omnyo self-improvement snapshots [--limit <n>] --json`, and `omnyo self-improvement snapshot <id> [--section <name>] --json`. The same operations are available through plugin RPC (`config`, `targets`, `save`, `saveSnapshot`, `snapshot`, `snapshots`).
