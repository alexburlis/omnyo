# Omnyo Customizer

Choose **Customize Omnyo** in the sidebar or command palette. To assign a shortcut, find **Customize Omnyo** in Settings → Keyboard. It has no default shortcut.

In **Pick** mode, hover any element to see its role, label, and size. Press `↑`/`↓` (or `[`/`]`) while hovering to step to a parent container or back down. Hold `⌥` (`Alt`) to interact with Omnyo normally so you can open menus or popovers before picking inside them. Press **Escape** to return to your draft (or close Customizer if no elements are picked).

In **Review** mode, the rest of Omnyo stays completely interactive. Drag the panel header to reposition it anywhere on screen; double-click the header to snap back to the bottom-right corner. Hover or focus a row to highlight its numbered outline on screen. Use **Pick** to add more elements (for multi-element batches, at least one note needs a comment; others act as visual/DOM references), **Download draft** to save a private JSON snapshot before reloading, or **Clear all** to reset the batch.

Auto-screenshots never block sending—if capture fails, the DOM snapshot is still attached and you can paste PNG, JPEG, WebP, or GIF images if helpful. Controls inside the composer toolbar can be captured without exposing editable input values.

Choose the chat folder with the searchable picker below the editor (worktrees and scratch folders fold under **Worktrees & other folders**). Use the model picker beside it for the provider, model, and reasoning level. Click **Set default** to save the current folder and model as your recurring default without opening Settings. You can also manage defaults in **Settings → Plugins → Omnyo Customizer → Chat defaults**.

Send starts one chat in the selected folder with the numbered comments, images, and diagnostic snapshot references. Outside Omnyo’s source, the request asks the agent to use settings, a theme, or a plugin. Customizer itself never opens a pull request.

CLI: `omnyo self-improvement config --json`, `omnyo self-improvement targets --json`, and `omnyo self-improvement configure '{"environmentId":"<env_id>","providerId":"<provider_id>","model":"<model_id>","reasoningLevel":"medium"}'`. The same operations are available through plugin RPC `config`, `targets`, and `save`.
