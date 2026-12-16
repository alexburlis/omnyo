# Omnyo Customizer

Choose **Customize Omnyo** in the sidebar or command palette. To add a shortcut, open **Settings → Keyboard** and search for **Customize Omnyo**. The command starts without a shortcut.

Pick an element and describe what you want to change. Select another element to add a comment, or choose **Pick next** to move the panel out of the way first. Text fields on the page stay usable while you write a comment, so use **Pick next** to pick one. The numbers on the page match your comments. You can edit or remove any change before sending. Press **Escape** to pause, then reopen Customizer in the same window to continue.

When Send is disabled, the panel identifies the first change that needs attention. Choose **Go to** to open that row. **Download draft** saves a local JSON file with your comments, available screenshots and diagnostic snapshots. Keep it private.

Review each screenshot before sending. The preview shows the selected element as it appeared when you picked it. The capture excludes private controls, editable content and embedded media; a picked text field shows its box and placeholder, never what was typed. You can remove a screenshot, skip a failed capture or pick the element again. Paste your own screenshots into the comment to add them. You can select elements in Omnyo itself, outside embedded browser frames.

Set a folder, provider, model and reasoning level once in **Settings → Plugins → Omnyo Customizer → Chat defaults**. Sending starts one chat in that folder with your numbered comments, screenshots and links to the click-time diagnostic snapshots. If the folder is unavailable, choose a new one in settings. For folders outside the Omnyo source, the chat uses settings, a theme or a plugin.

Each diagnostic snapshot records element attributes, layout, computed styles, surrounding elements, the React component stack and recent page diagnostics. It excludes form values, editable text and the Customizer panel.

The CLI supports `omnyo self-improvement config --json`, `omnyo self-improvement targets --json`, `omnyo self-improvement configure '{"environmentId":"<env_id>","providerId":"<provider_id>","model":"<model_id>","reasoningLevel":"medium"}'`, `omnyo self-improvement snapshots [--limit <n>] --json`, and `omnyo self-improvement snapshot <id> [--section <name>] --json`. The same operations are available through plugin RPC (`config`, `targets`, `save`, `saveSnapshot`, `snapshot`, `snapshots`).
