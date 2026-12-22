# Connected sources

Use `canvas_sources({})` to list compact metadata, freshness and small row
previews. Before editing a saved connection, call `canvas_sources({id:"api-reach"})`.
Its one-entry array includes the complete validated `source.definition`, including
the query or API configuration, with the same bounded dataset preview. Modify
the intended definition fields and pass the definition to `canvas_source`.
Protected credential settings are excluded from both reads.

New sources default to `intervalSeconds:0`, meaning manual refresh.
Manual sources accept agent-pushed or pasted datasets and cannot poll. JSON, MCP,
GSC, PostHog and Cloudflare sources can opt into polling from 60 to 86400 seconds. Canvas checks
due sources each minute while their chat board is enabled or their project section is active. Pause stops polling. A
failed refresh retains the last successful dataset with an explicit error and
historical-data notice; retries back off up to an hour, and failed sources retry
at once when the schedule resumes after the computer slept. Refresh remote API sources with `canvas_refresh`. Push
manual datasets with `canvas_data` instead. Never describe cached data as a
successful fresh read.

| Provider     | Configuration                                                                                                                                                                             |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manual`     | No remote configuration. Use `canvas_data` to replace its scalar dataset.                                                                                                                 |
| `json`       | Public HTTPS `url`, declared typed `columns`, optional `rowsPath`, per-column `path`, and optional approved credential slot `apiToken1` or `apiToken2`.                                   |
| `mcp`        | Streamable HTTP MCP server `url` on an origin the owner listed in `mcpOrigins`, a read-only `tool`, an optional `arguments` object, then the `json` fields.                               |
| `gsc`        | A Search Console broker command in Canvas settings, `siteUrl`, ISO `startDate` and `endDate`, optional `dimensions` and `limit`.                                                          |
| `posthog`    | A PostHog personal API key and address in Canvas settings, numeric `projectId` and a `query` string.                                                                                      |
| `cloudflare` | Cloudflare GraphQL Analytics: `zoneTag`, a read-only `query`, `rollingHours` (1–744), optional `alignTo` `hour` or `minute`, then `rowsPath`, `columns` and a required `credential` slot. |

A `cloudflare` source POSTs only to `https://api.cloudflare.com/client/v4/graphql`
with its slot token, so the slot's approved origin must be
`https://api.cloudflare.com`. Use a token limited to the zone's Analytics Read
permission. The query may declare only `$zoneTag`, `$start`, `$end`,
`$startDate` and `$endDate`; each refresh fills them with the rolling window,
ending at the last complete hour or minute in UTC. Queries containing
`mutation`, `subscription` or `fragment` are refused. `rowsPath` starts inside
the first returned zone, for example `["series"]` for an aliased dataset.

The provider connections read data. Keep existing accounts, access and approved
budgets. An `mcp` source calls `tools/call` only for a tool that the server's
`tools/list` marks `readOnlyHint: true`, and only on an origin the owner listed
in the `mcpOrigins` setting; those two checks are its read-only guard. Canvas
maps the tool's `structuredContent`, or else its first text block parsed as
JSON, through `rowsPath` and `columns` like a `json` source. Tool `arguments`
hold scalars, scalar arrays or one nested object of those, up to 4,096 bytes.

Source rows have declared `string`, `number` or `boolean` columns and may
contain null values. Limits are 30 sources per board, 24 columns, 2,000 rows
and a 2 MiB serialized dataset. Declare `provenance.windowLabel`, `timezone`,
`cohort` and `unit` for meaningful comparisons. Do not imply a conversion funnel
between different populations or time windows.

Configure a manual source through `canvas_source` with this illustrative shape:

```json
{
  "id": "example-reach",
  "title": "Example browser cohort",
  "provider": "manual",
  "provenance": {
    "windowLabel": "Illustrative sample",
    "timezone": "UTC",
    "cohort": "Example accepted browser IDs",
    "unit": "browser IDs"
  }
}
```

Push its dataset with `canvas_data`:

```json
{
  "sourceId": "example-reach",
  "columns": [
    { "key": "week", "label": "Week", "type": "string" },
    { "key": "browsers", "label": "Browsers", "type": "number" }
  ],
  "rows": [{ "week": "Example week", "browsers": 42 }]
}
```

Bind a module with
`{"sourceId":"example-reach","view":"bar","x":"week","y":"browsers"}`.
Record the returned dataset revision in an interpretation's `evidence` metadata.
If that revision changes, review the interpretation before updating its evidence
record. Data refreshes never rewrite authored claims automatically.

Inspection, source configuration, refresh and push tool responses contain
previews of at most five rows, eight columns and 80 characters per text cell.
Use `canvas_dataset` for complete analysis through bounded pages:

```json
{
  "sourceId": "example-reach",
  "offset": 0,
  "limit": 50,
  "columns": ["week", "browsers"],
  "expectedRevision": 1
}
```

Use the current returned revision, not the example `1`. Pages return `revision`,
`capturedAt`, `provenance`, selected `columns`, `rows`, `offset`, `totalRows` and
`nextOffset`. Default limit is 50 and maximum is 200. The 30,000-byte row budget
can shorten a page. Continue at `nextOffset` until it is null. Keep the same
`expectedRevision` on later pages. If data changes, restart with its new revision.
If one row exceeds the byte budget, select fewer columns. Do not treat previews
or the first page as the full dataset.

Credentials belong in server-only settings. The user can enter them in Canvas
plugin settings. `canvas_source_credential` accepts `{slot,reference,origin?}`
with an `op://vault/item/field` reference, not a raw token, and reads it through
the local 1Password CLI. Each slot requires a matching approved reference and
HTTPS origin in Canvas settings. GSC sources need the user's broker command in
Canvas settings; without it, explain that setup instead of retrying. When you
point the user at settings, name the section they will see: Custom API 1 and 2
hold `apiOrigin1`/`apiToken1` and `apiOrigin2`/`apiToken2`, PostHog holds the
personal API key, Google Search Console holds the broker command and MCP
servers holds `mcpOrigins`. No
credential is returned by source tools or placed in HTML, notes, datasets or
chat output.
