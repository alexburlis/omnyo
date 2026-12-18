# Omnyo Customizer

Choose **Customize Omnyo** in the sidebar or command palette. To assign a shortcut, find **Customize Omnyo** in Settings → Keyboard. It has no default shortcut.

Pick an element and describe the change. Click another element or use **Pick next** to collapse the panel first. Text fields on the page stay usable while a comment is open; use **Pick next** to pick one. The numbered outlines match the comments. Select a row to edit it or remove a change with the trash button. The arrow moves the panel out of the way. Escape or closing the panel pauses the batch until you reopen Customizer in this window.

Paste screenshots into a comment or use **+** to choose PNG, JPEG, WebP or GIF files. Click a thumbnail to enlarge it, or use its **×** to remove it. The automatic capture omits private controls and editable content. A text field can show its placeholder but never its value. If capture fails, add your own screenshot or choose **Skip screenshot**.

Choose the chat folder below the editor. Use the chat picker for the provider, model and reasoning level. These choices apply to all changes in this batch. Set recurring defaults in **Settings → Plugins → Omnyo Customizer → Chat defaults**.

Send starts one chat in the selected folder with the numbered comments, images and diagnostic snapshot references. Outside Omnyo’s source, the request asks the agent to use settings, a theme or a plugin. Customizer itself never opens a pull request.

If another change needs attention, choose **Go to**. Before reloading or closing the window, use **Download draft** to save comments, images and diagnostic snapshots in a private JSON file.

CLI: `omnyo self-improvement config --json`, `omnyo self-improvement targets --json`, and `omnyo self-improvement configure '{"environmentId":"<env_id>","providerId":"<provider_id>","model":"<model_id>","reasoningLevel":"medium"}'`. The same operations are available through plugin RPC `config`, `targets`, and `save`.
