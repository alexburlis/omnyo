# Omnyo Customizer

Choose **Customize Omnyo** in the sidebar or command palette. To assign a shortcut, find **Customize Omnyo** in Settings → Keyboard. It has no default shortcut.

Pick an element and describe the change. Click another element or use **Pick next** to collapse the panel first. The numbered outlines match the comments. Select a row to edit it or remove a change with the trash button. The arrow moves the panel out of the way. Escape or closing the panel pauses the batch until you reopen Customizer in this window.

When Send is disabled, follow the message above it to the first change that needs attention. Use **Download draft** to save a local JSON file with your comments, available screenshots and diagnostic snapshots before reloading or closing the window. Keep this file private.

Each comment includes a preview of the selected element rendered at click time. You can remove a screenshot before sending. Private controls and editable content are excluded. If a capture fails, explicitly skip the screenshot or remove the change and pick again. The picker works in the Omnyo document, outside embedded browser frames.

Set a ready folder, provider, model and reasoning level once in Settings → Plugins → Omnyo Customizer → Chat defaults. Sending starts one chat there with the numbered requests, PNG attachments, selected UI context and saved diagnostic snapshot references. No agent starts until you send. For folders outside Omnyo source, the chat is asked to use settings, a theme or a plugin.

CLI: `omnyo self-improvement config --json`, `omnyo self-improvement targets --json`, and `omnyo self-improvement configure '{"environmentId":"<env_id>","providerId":"<provider_id>","model":"<model_id>","reasoningLevel":"medium"}'`. The same operations are available through plugin RPC `config`, `targets`, and `save`.
