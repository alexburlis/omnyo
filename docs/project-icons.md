# Generated project icons

Export a square PNG from the same artwork used for the release app. Write it to
`icon.png` at the default project source root and track it in Git. For example,
copy the 256 × 256 PNG before removing a temporary macOS icon set. Skip dev
variants and write only when the image changes. After regenerating, check
`git diff --exit-code -- icon.png` and commit artwork changes with the PNG.

Automatic discovery prefers this file. Workspace change notifications refresh
the matching checkout, including replacements at the same path. A custom icon
takes precedence until you select **Use automatic icon** in project settings.
