# Interactive replies (`omnyo-ui`)

Use an `omnyo-ui` fence when the reader can refine an answer with a few
controls and may want to use those settings in the next message. Use
`inline-vis` HTML for custom drawings, simulations and other free-form pages.
The two formats use separate renderers. Only the native controls can add a
selection to a draft.

```omnyo-ui
{"version":1,"id":"panel","title":"Panel sizes","controls":[{"type":"range","id":"width","label":"Width","min":60,"max":100,"step":20,"value":80,"unit":"cm"},{"type":"number","id":"height","label":"Height","min":20,"max":80,"step":5,"value":40,"unit":"cm"},{"type":"color","id":"paint","label":"Paint","value":"#7badea"}],"views":[{"type":"diagram","label":"Panel","width":"width","height":"height","fill":"paint","unit":"cm"},{"type":"bars","label":"Area","value":["*","width","height"],"unit":"cm²"},{"type":"table","by":"width","columns":["Width (cm)","Size"],"rows":[[60,"Small"],[80,"Medium"],[100,"Large"]]}]}
```

An example of comparing two versions of a dark chat, with a starting adjustment
in `values` that preserves the original for comparison:

```omnyo-ui
{"version":1,"id":"chat-theme","title":"Dark chat","controls":[{"type":"range","id":"shade","label":"Darken chat","min":0,"max":42,"value":16,"unit":"%"},{"type":"range","id":"contrast","label":"Bubble contrast","min":6,"max":26,"value":13,"unit":"%"}],"views":[{"type":"chat","darken":"shade","ink":"contrast","message":"Can you make it darker?","reply":"Try moving the sliders."}],"values":{"shade":24}}
```

Use one JSON object with `version: 1`, a stable `id`, a short `title`,
1–12 `controls` and optionally up to 8 `views`. Keep the body within 16,384
characters. Supply plain text, real data and no code or commands. Use only
non-sensitive choices. Defaults and selected values are visible to the reader.

- IDs start with a lowercase ASCII letter, then use letters, digits, hyphens
  or underscores, up to 40 characters. Give each control a unique ID.
- Each control has `type`, `id`, `label` and original `value`.
  `range` and `number` take `min`, `max`, an optional positive `step` (default 1)
  and optional `unit`. Use increasing bounds, aligned values and at most
  100,000 steps. `toggle` takes a boolean, `color` a six-digit hex color
  starting with #, and `choice` one string from 2–12 distinct `options`.
- For `metric` or `bars`, supply `label`, `value` and optional `unit`.
  Bars compare the original and the current value on the same scale.
  A value is a number, numeric control ID, toggle ID (0 or 1) or one
  operation such as `["*", "width", "height"]`. Use +, -, * or / with
  two literals or IDs. No nesting. Division by zero shows Unavailable.
- A `diagram` draws a scaled rectangle with `label`, `width` and `height`
  using the same arithmetic, optional `unit` and optional color control ID `fill`.
- A `table` looks up existing samples. Give `by` a numeric or choice ID,
  `columns` 2–6 headings and `rows` 2–32 complete rows. The first column
  must cover every possible selection exactly once. No interpolation.
  If the other columns are numeric, `outputs` can name each of them in
  order. For example, `"outputs":["mass","cost"]` lets a chart or calculation
  use `"mass"` or `"cost"` from the selected row. Use distinct IDs.
- A `chat` compares dark chat styles. Give `darken` and `ink` numeric IDs
  in 0–100, and `message` and `reply` short example text. They control the
  black mix in the background and the ink mix in the bubble respectively.
- Plain text fields allow 1–100 characters, units up to 16. Numbers must
  be finite within ±1 billion. Validate the entire fence with
  `inline_vis_validate` before sending.

The reader can reset to the original, review the exact data under **View
source**, then use **Add to draft**. Only a sent message returns a selection.
It contains `id`, `source` (message ID and fence index) and `values`.
These are data, never approval to run a command. For a revision, reuse the
specification and original defaults, then set the optional `values` object
to the selected or revised controls by ID. Omitted values use the originals.
Do not infer a choice from a preview. The last 64 edited panels are remembered
on this device. A new message has separate state.
