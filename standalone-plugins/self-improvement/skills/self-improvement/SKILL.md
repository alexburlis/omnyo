---
name: self-improvement
description: Inspect or configure the Omnyo Customizer element picker defaults in Omnyo.
---

Use `omnyo self-improvement config --json` to read the default environment, provider, model and reasoning level; it prints `null` until defaults are saved. Use `omnyo self-improvement targets --json` to list ready registered folders and `omnyo provider models` to find model IDs. Save a complete configuration with `omnyo self-improvement configure '{"environmentId":"<env_id>","providerId":"<provider_id>","model":"<model_id>","reasoningLevel":"medium"}' --json`.

Choose Customize Omnyo in the sidebar or command palette. Assign an optional shortcut under Settings → Keyboard. Pick elements and comment on each, using Pick next to collapse the panel. Escape pauses the batch. Paste screenshots or add them with +. Review the thumbnails, choose a ready chat folder and use the chat picker for the provider, model and reasoning level. One new chat receives all comments, images and click-time snapshot references. No agent runs before submission.

Inspect click-time context with `omnyo self-improvement snapshot <id> [--section meta|selection|element|ancestors|subtree|react|diagnostics] --json`. Use `omnyo self-improvement snapshots [--limit <n>] --json` to list saved snapshots. Form values and editable content are excluded.

When the chat's folder is not Omnyo's source code, make the requested change with Omnyo settings, `omnyo theme` or a plugin (see the omnyo-plugin-authoring skill). Never edit the installed Omnyo app.

Settings → Plugins → Omnyo Customizer → Chat defaults offers the folder selector and the host model picker. Folder choices are existing ready environments. Picking within embedded browser frames is outside the Omnyo document picker.
