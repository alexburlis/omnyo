# Inline UI format selection, tones, and examples

## Example: approval request

This replaces three paragraphs that repeat the scope, cost and policy twice.

**Approve the newsletter launch?** Built and verified; the email sender is created and **paused**.

::status-table{label="Approval covers" columns="Effect|Status" labels="Email sender, API key, DNS and bounce handling|Test emails|Push, CI, merge and deploy example.com|Activate signup" values="Needs approval|Max 5|Needs approval|Needs approval" tones="warning|warning|warning|warning" details="New sending key|2 to the test inbox, 3 to the provider's test addresses||Footer signup with double opt-in"}

::status-table{label="Verified" labels="Build, lint, types|Route and browser checks|Public candidate" values="Passed|Passed|Committed 4c2e127" tones="positive|positive|info"}

::metric-row{labels="Email sends|Fixed cost" values="$0.10 / 1,000|$0.00 / month" details="Published per-email rate|Excludes data transfer and monitoring"}

::file-card{title="Email and form preview" href="/absolute/path/preview.html" meta="Form and three emails"}

::file-card{title="Launch approval scope" href="/absolute/path/launch-scope.md" meta="Exact effects and limits" kind="link"}

## Example: what changed

::status-table{label="What changed" columns="Drop|New behavior" labels="Junk Rare, even Ancestral|Rare with 2+ useful stats|Any Greater Affix|All Legendaries" values="Hidden|Gold|Cyan|Visible" tones="negative|warning|info|neutral"}

Never wrap a directive in a code fence. Only `status-table` and `file-card` fences are read: a two- or three-column Markdown table (✅ ❌ ⚠️ set the tone; a third column becomes the details) or `title:`/`href:`/`meta:` lines. A fence that does not parse falls back to plain text or stays code (validate with `inline_ui_validate` first), and every other fence language stays code.

## Choose the format

| Information                                                     | Use                                          | Keep beside it                                   |
| --------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------ |
| Ordinary results, checks, changes, scope, risks, or comparisons | **Standard Markdown** (table or bullet list) | Inline code, clickable links, and brief context  |
| Short plain-text statuses where colored pills clearly help      | `status-table`                               | Tone per value; plain text only (no backticks)   |
| An image                                                        | Markdown image                               | Native click-to-open preview                     |
| Saved plan document or key deliverable / download               | `file-card`                                  | Verified local path or URL + short meta line     |
| Two to four headline quantities                                 | `metric-row`                                 | Measurement window and units                     |
| One observed series over time                                   | `mini-chart`                                 | Dates, time zone and missing coverage            |
| Named categories or one benchmark condition                     | `comparison-bars`                            | Full names and one common unit                   |
| Two conditions measured on the same categories                  | Paired `comparison-bars`                     | Series names, sample size and measurement limits |
| Ordered stages, a flow or a status sequence                     | `ordered-steps`                              | Explicit supplied states, timestamp and evidence |
| Quantity toward a known total                                   | `progress`                                   | Actual numerator and denominator                 |
| Rows with links, `@thread` mentions, backticks, or 4+ columns   | **Markdown table**                           | One row per item, with links in the cells        |
| One important conclusion or required owner action               | `callout` or ordinary Markdown               | The reason it matters                            |

## Validate before sending

Before sending any message that contains an Inline UI directive (`::status-table`, `::file-card`, `::metric-row`, `::mini-chart`, `::comparison-bars`, `::ordered-steps`, `::callout`, `::inline-badge`, `::progress`) or a `status-table`/`file-card` code fence, run the validator on the draft:

- **Agent tool:** call `inline_ui_validate` with `{ "markdown": "<draft reply or block>" }`. It checks directive line boundaries, plain-text rules (rejecting backticks/links/bold/`@thread`), attribute names, `labels`/`values`/`tones`/`details` column counts, tone vocabulary, step states, chart numbers, and local `file-card` path existence on this chat's machine.
- **CLI fallback:** pass the draft to `omnyo inline-ui validate --markdown "<draft>" --json` for multiline drafts (or pipe a single directive line via `--markdown-stdin --json`); exits `0` when valid, `1` with actionable error codes when invalid.

Fix every reported error and re-validate — or fall back to standard Markdown — before sending.

## Tones

Every `tone` and `tones` attribute, on any block, uses one vocabulary: `neutral`, `info`, `positive`, `warning`, `negative` or `muted`. Tone by meaning, not decoration: `positive` = passed, done, kept; `warning` = needs approval, pending, partial; `negative` = failed, removed, blocked; `info` = changed, new, reference; `muted` = skipped, unchanged; `neutral` = a plain fact. `success`, `error` and `note` are accepted aliases and render as `positive`, `negative` and `info`. Any other word, such as `danger`, is invalid.

Historical chat evidence stays historical. A queued job is queued; a passing source check does not establish runtime success. Neutral process diagrams omit states. Do not convert a partial checklist, estimated effort or planned work into a completion percentage. Use ordinary Markdown for a simple fact or comparison that needs no visual.

## Images

Render image deliverables inline by default with standard Markdown image syntax:

```markdown
![Description](/absolute/path/image.png)
```

Use the actual image path or URL. Omnyo's native image renderer supplies the
click-to-open preview; do not replace it with a file card or text link alone.
Add a separate download link only when useful. Follow an explicit user request
for a different presentation.
