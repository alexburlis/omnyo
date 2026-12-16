# Omnyo Customizer

Choose **Customize Omnyo** in the sidebar or command palette. To add a shortcut, open **Settings → Keyboard** and search for **Customize Omnyo**. The command starts without a shortcut.

Pick an element and describe what you want to change. Select another element to add a comment, or choose **Pick next** to move the panel out of the way first. Text fields on the page stay usable while you write a comment, so use **Pick next** to pick one. The numbers on the page match your comments. You can edit or remove any change before sending. Press **Escape** to pause, then reopen Customizer in the same window to continue.

Paste screenshots into a comment or use **+** to choose PNG, JPEG, WebP or GIF files. Click a thumbnail to enlarge it, or use its **×** to remove it. The automatic capture omits private controls and editable content. A text field can show its placeholder but never its value. If capture fails, add your own screenshot or choose **Skip screenshot**.

Choose the chat folder below the editor. Use the chat picker for the provider, model and reasoning level. These choices apply to all changes in this batch. Set recurring defaults in **Settings → Plugins → Omnyo Customizer → Chat defaults**.

Send starts one chat in the selected folder with the numbered comments, images and diagnostic snapshot references. Outside Omnyo’s source, the request asks the agent to use settings, a theme or a plugin. Customizer itself never opens a pull request.

If another change needs attention, choose **Go to**. Before reloading or closing the window, use **Download draft** to save comments, images and diagnostic snapshots in a private JSON file.

Each diagnostic snapshot records element attributes, layout, computed styles, surrounding elements, the React component stack and recent page diagnostics. It excludes form values, editable text and the Customizer panel.

The CLI supports `omnyo self-improvement config --json`, `omnyo self-improvement targets --json`, `omnyo self-improvement configure '{"environmentId":"<env_id>","providerId":"<provider_id>","model":"<model_id>","reasoningLevel":"medium"}'`, `omnyo self-improvement snapshots [--limit <n>] --json`, and `omnyo self-improvement snapshot <id> [--section <name>] --json`. The same operations are available through plugin RPC (`config`, `targets`, `save`, `saveSnapshot`, `snapshot`, `snapshots`).
