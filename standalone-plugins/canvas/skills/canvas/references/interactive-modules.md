# Interactive HTML in Canvas

Copy a complete example into the `html` field of an HTML module. Each runs in
the Canvas frame and uses its shared styles. Use controls when they make an
action or exploration easier. Keep the board's main evidence and comparisons
visible together.

Use `canvas-surface` for a theme-ink tint at 6% opacity when a grouped control,
selection or standalone prototype needs a background. Use `canvas-popover` for
the same neutral tint over the opaque card color. Both adapt to light and dark
themes. Give layout its own spacing and use theme accents sparingly for meaning.

## Menu for secondary actions

Keep the main content visible. Hover opens Options with a mouse. Click, tap or
press Enter to open it independently. Escape closes it and restores focus.
Reserve enough room for the open menu so hovering keeps nearby content in place.

```html
<details style="min-block-size:5.5em">
  <summary style="width:fit-content;cursor:pointer">Options</summary>
  <div class="canvas-controls canvas-popover" style="padding:8px;margin-top:4px">
    <button type="button" aria-expanded="true" aria-controls="review-note">Hide note</button>
  </div>
</details>
<p id="review-note" class="canvas-note">Check this result at phone width.</p>
<script>
  (() => {
    const note = document.currentScript.previousElementSibling;
    const menu = note.previousElementSibling;
    const summary = menu.querySelector("summary");
    const action = menu.querySelector("button");
    let pinned = false;

    summary.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") menu.open = true;
    });
    menu.addEventListener("pointerleave", () => {
      if (!pinned && document.activeElement !== action) menu.open = false;
    });
    summary.addEventListener("click", (event) => {
      event.preventDefault();
      pinned = !pinned;
      menu.open = pinned;
    });
    menu.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !menu.open) return;
      pinned = false;
      menu.open = false;
      summary.focus();
    });
    action.addEventListener("click", () => {
      note.hidden = !note.hidden;
      action.textContent = note.hidden ? "Show note" : "Hide note";
      action.setAttribute("aria-expanded", String(!note.hidden));
      pinned = false;
      menu.open = false;
      summary.focus();
    });
  })();
</script>
```

## Tabs for alternate views

Use tabs when readers switch between representations of one subject. Use
adjacent modules for comparisons they need to see at once.

```html
<style>
  [role="tab"][aria-selected="true"] {
    border-color: var(--brand);
    font-weight: 600;
  }
</style>
<div>
  <div class="canvas-controls" role="tablist" aria-label="Review details">
    <button
      type="button"
      role="tab"
      id="summary-tab"
      aria-controls="summary-panel"
      aria-selected="true"
    >
      Summary
    </button>
    <button
      type="button"
      role="tab"
      id="detail-tab"
      aria-controls="detail-panel"
      aria-selected="false"
      tabindex="-1"
    >
      Details
    </button>
  </div>
  <div
    role="tabpanel"
    id="summary-panel"
    aria-labelledby="summary-tab"
    tabindex="0"
    style="margin-top:8px"
  >
    The layout is ready for a narrow-screen review.
  </div>
  <div
    role="tabpanel"
    id="detail-panel"
    aria-labelledby="detail-tab"
    tabindex="0"
    style="margin-top:8px"
    hidden
  >
    Check the menu, filter and keyboard focus at phone width.
  </div>
</div>
<script>
  (() => {
    const root = document.currentScript.previousElementSibling;
    const tabs = [...root.querySelectorAll('[role="tab"]')];

    function select(active) {
      for (const tab of tabs) {
        const selected = tab === active;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
        document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
      }
      active.focus();
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => select(tab));
      tab.addEventListener("keydown", (event) => {
        const targets = {
          ArrowLeft: (index + tabs.length - 1) % tabs.length,
          ArrowRight: (index + 1) % tabs.length,
          Home: 0,
          End: tabs.length - 1,
        };
        if (!Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        select(tabs[targets[event.key]]);
      });
    });
  })();
</script>
```

## Filter for a list or dataset

Start with all records visible. Label the filter, show the visible count and
keep an empty state. Use the same pattern with rows from a bound dataset.

```html
<div>
  <div class="canvas-controls canvas-surface" style="padding:8px">
    <label for="review-filter">Show checks</label>
    <select id="review-filter">
      <option value="all">All</option>
      <option value="open">Open</option>
      <option value="done">Done</option>
      <option value="blocked">Blocked</option>
    </select>
    <span role="status">3 of 3 checks</span>
  </div>
  <ul>
    <li data-state="open">Open · Check mobile layout</li>
    <li data-state="done">Done · Review release notes</li>
    <li data-state="open">Open · Verify the upgrade flow</li>
  </ul>
  <p class="canvas-note" hidden>No checks match this filter.</p>
</div>
<script>
  (() => {
    const root = document.currentScript.previousElementSibling;
    const filter = root.querySelector("select");
    const status = root.querySelector('[role="status"]');
    const empty = root.querySelector(".canvas-note");
    const rows = [...root.querySelectorAll("[data-state]")];

    filter.addEventListener("change", () => {
      for (const row of rows) {
        row.hidden = filter.value !== "all" && filter.value !== row.dataset.state;
      }
      const count = rows.filter((row) => !row.hidden).length;
      status.textContent = count + " of " + rows.length + " checks";
      empty.hidden = count > 0;
    });
  })();
</script>
```

## Linked selection across modules

Use a named selection channel when a chart or row should update a nearby detail
module. Keep the primary comparison visible. Copy the two blocks into separate
HTML nodes on the same board or project section. A selection lasts in the
current app session. It is a display preference and does not edit sources or
trigger an action outside the board.

The frame API is `canvasSelection.set(channel, value)` and
`canvasSelection.subscribe(channel, callback)`. Channel names start with a
lowercase letter and can contain lowercase letters, digits and hyphens, up to
40 characters. Values are short strings up to 160 characters, or `null` to
reset. Each frame can subscribe to 32 channels. The callback receives the
current value when it subscribes. Author an understandable default for
`null`, publish changes from the reader's controls, and use distinct channels
for unrelated questions.

```html
<div class="canvas-controls" role="group" aria-label="Device details">
  <button type="button" data-device="iphone-16" aria-pressed="true">
    iPhone 16 · 4 of 4 passed
  </button>
  <button type="button" data-device="iphone-se" aria-pressed="false">
    iPhone SE · 2 of 4 passed
  </button>
</div>
<script>
  (() => {
    const buttons = [...document.currentScript.previousElementSibling.querySelectorAll("button")];
    canvasSelection.subscribe("release-device", (value) => {
      for (const button of buttons) {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.device === (value ?? "iphone-16")),
        );
      }
    });
    for (const button of buttons) {
      button.addEventListener("click", () =>
        canvasSelection.set("release-device", button.dataset.device),
      );
    }
  })();
</script>
```

```html
<p class="canvas-surface" style="padding:8px" aria-live="polite">
  All four iPhone 16 checks passed.
</p>
<script>
  (() => {
    const detail = document.currentScript.previousElementSibling;
    canvasSelection.subscribe("release-device", (value) => {
      detail.textContent =
        value === "iphone-se"
          ? "Two iPhone SE checks are open: layout and VoiceOver."
          : "All four iPhone 16 checks passed.";
    });
  })();
</script>
```

## Tooltips that can be pinned

Put the label and unit on the visual. Use a tooltip for a definition, source or
caveat. Reveal it on hover or focus and allow click or tap to pin it. Reserve
its space within the module so it cannot cover adjacent modules.

```html
<div>
  <button type="button" aria-describedby="launch-note" aria-pressed="false">
    About median cold launch
  </button>
  <p
    class="canvas-popover canvas-note"
    id="launch-note"
    role="tooltip"
    style="visibility:hidden;padding:8px"
  >
    Median elapsed time from opening the app to its first interactive screen.
  </p>
</div>
<script>
  (() => {
    const root = document.currentScript.previousElementSibling;
    const button = root.querySelector("button");
    const tip = root.querySelector("[role=tooltip]");
    let pinned = false;
    let dismissed = false;

    function render() {
      const preview = root.matches(":hover") || document.activeElement === button;
      tip.style.visibility = pinned || (!dismissed && preview) ? "visible" : "hidden";
      button.setAttribute("aria-pressed", String(pinned));
    }

    function preview() {
      dismissed = false;
      render();
    }

    root.addEventListener("pointerenter", preview);
    root.addEventListener("pointerleave", render);
    button.addEventListener("focus", preview);
    button.addEventListener("blur", render);
    button.addEventListener("click", () => {
      pinned = !pinned;
      dismissed = !pinned;
      render();
    });
    root.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      pinned = false;
      dismissed = true;
      render();
    });
  })();
</script>
```

## What-if controls

Use a slider for a bounded assumption. Include the exact value and unit, an
editable numeric input when precision matters, the formula, and a reset.
Keep the assumption separate from observed data.

```html
<div class="canvas-surface" style="padding:8px">
  <p>Illustrative cost at €0.04 per check</p>
  <div class="canvas-controls" style="margin-block:8px">
    <label for="checks-slider">Checks per month</label>
    <input
      id="checks-slider"
      type="range"
      min="0"
      max="1000"
      step="1"
      value="250"
      style="max-width:100%;accent-color:var(--brand)"
    />
    <input
      aria-label="Exact checks per month"
      type="number"
      min="0"
      max="1000"
      step="1"
      value="250"
      style="width:80px"
    />
    <button type="button">Reset</button>
  </div>
  <output for="checks-slider">€10.00 per month</output>
</div>
<script>
  (() => {
    const root = document.currentScript.previousElementSibling;
    const slider = root.querySelector("input[type=range]");
    const quantity = root.querySelector("input[type=number]");
    const output = root.querySelector("output");

    function render(value) {
      slider.value = value;
      quantity.value = slider.value;
      output.textContent = "€" + (Number(slider.value) * 0.04).toFixed(2) + " per month";
    }

    slider.addEventListener("input", () => render(slider.value));
    quantity.addEventListener("change", () => render(quantity.value || slider.value));
    root.querySelector("button").addEventListener("click", () => render(slider.defaultValue));
  })();
</script>
```
