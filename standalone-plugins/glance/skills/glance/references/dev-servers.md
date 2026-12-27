# Dev servers on each chat

`omnyo glance servers [chat] --json` reads the current chat's active managed
previews and its most recently observed inactive server. The desktop composer
shelf exposes Open for a running preview and Restart for a stopped saved recipe.
On mobile, the chat header's server button shows the count and status and opens
those controls in Omnyo's drawer. The recent stopped server shows "Last seen
running …" when it was observed online before, or "Not seen running yet" when it
has only a registered recipe.

For a server the user will open, read `omnyo guide previews`, then use
`omnyo preview register --thread <id> --url <fixed-loopback-url> -- <verified-command...>`
and `omnyo preview restart <preview-id>`. Then run
`omnyo glance servers --remember <preview-id>` to associate the returned binding
with this chat, including a recipe reused from another chat in the same
workspace. Register the exact argv and working directory on the owning host.
When the server needs credentials, launch it through the project's existing
script or launcher that loads them; never put secrets in recipe arguments. Do
not infer a command from an old URL or adopt an unrelated process. Existing
`omnyo preview status` and `restart` commands use the same lifecycle owner as
the shelf.
