# Inline UI

Native React blocks inside Omnyo messages, with consistent assistant typography. Native charts inherit Omnyo's theme and need no HTML file or external library.

Supported message directives: `status-table`, `file-card`, `metric-row`, `mini-chart`, `comparison-bars`, `ordered-steps`, `callout`, `inline-badge`, `progress`. Place each on its own line and interleave normal Markdown. See [the native-block skill](skills/inline-ui/SKILL.md) for exact syntax.

Agent instructions tell agents to use **standard Markdown by default** and use Inline UI blocks selectively when a specialized widget clearly adds clarity (or a `file-card` is needed for a saved plan/deliverable). Before sending any Inline UI directive or `status-table`/`file-card` fence, agents validate the draft with the `inline_ui_validate` tool (or `omnyo inline-ui validate --markdown "<draft>"` / `--markdown-stdin` for one directive line).

Status tables color each value by meaning (positive, warning, negative, info, muted or neutral). File cards resolve local paths against the containing message's machine/workspace, check that the file exists there, and use Omnyo's semantic file link to open the preview. A missing file shows **File not found** with the checked path, no link and no plan actions; cards check again when the window regains focus. Web URLs use Omnyo's Markdown renderer. Unavailable file locations stay visibly unavailable instead of navigating to a website path.

Comparison bars keep full category names and exact numbers visible, with an optional second series on the same scale. Ordered steps show a neutral flow or explicitly supplied states. Neither block infers measurements or completion.

Assistant text gets clearer paragraph/list spacing, heading hierarchy, tables, inline code and blockquotes. User messages, composer inputs, file previews and syntax token colors retain their existing styles. Disabling the plugin removes the typography changes.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm format:check
pnpm test:e2e -- --output /absolute/owned-proof-directory
omnyo plugin build
omnyo plugin install . --yes
```

The SDK version matches the installed Omnyo scaffold; its exact package version is the sole exception to the seven-day dependency age rule. Other dependency versions meet that rule. No remote repository, publication, provider changes or additional paid service.

## Plan actions

Whenever you create or update a saved plan document, include a `file-card` with its actual local Markdown path. When the Plans and waits plugin is installed and running, it reads the content and ownership before offering actions. On a draft, **Prepare for execution** asks the source chat to update only the plan. The card checks again when that chat finishes. Only implementation-ready plans with remaining executable work and acceptance checks show the machine and model pickers beside **Execute**. The laptop icon lets you choose a machine for this run. It defaults to the current chat’s machine. Finished plans show **Completed**; exhausted progress shows **No remaining steps**. Linked live owners show **Running** with **Open run**. Manual execution without a linked owner shows **In progress**, never a new Execute action. Required gates show **Blocked**; an unfinished idle run shows **Stopped** with **Open run**. Ambiguous starts retain **Check run**. Ordinary documents and web links keep their file-opening behavior. These rules apply to existing cards, including fences. Execute preserves current authority and spending gates.

Cards for the same plan in one chat share a single check. A card keeps its actions on screen while it refreshes, so the first click always lands. It updates by itself when its run starts, stops or finishes, and ignores unrelated chats.

The Plans and waits plugin handles file reads, validation, defaults, execution and recovery. If it is disabled, file cards stay available without plan actions. Inline UI does not run a plan while rendering a card. Saved ExecPlans should always be returned as a file card with the actual local path. Settings → Plans and waits → Plan execution defaults controls automatic or fixed model selections. Ordinary files and web links keep their existing behavior.

## HTML and Markdown previews

`inline-vis` fences and `::inline-vis{file="…"}` directives are rendered by
Omnyo's builtin Inline Visualizations plugin (`plugins/inline-vis`), which also
gives agents its own instructions, skill and validator while it is enabled.
Inline UI 0.4 carried a copy of that renderer; 0.5 removed it, so the two
plugins never register the same directive or fence language.

## Credits

Inline UI 0.4 carried the HTML and Markdown renderer from the
[inline-vis plugin in bb](https://github.com/get-bb/bb/tree/main/plugins/inline-vis),
created by Michael Yong and the bb contributors and extended by Omnyo. The
original MIT copyright and permission notice are preserved in [LICENSE](LICENSE)
and the attribution in [NOTICE](NOTICE).
