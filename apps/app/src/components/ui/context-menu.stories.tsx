import { useEffect, useRef } from "react";
import {
  CatalogPage,
  Example,
  Facts,
  FrameBody,
  Frames,
  Guide,
  Section,
} from "../../../.ladle/catalog/catalog-page";
import { ContextMenuExample } from "../../../.ladle/catalog/examples/context-menu";
import contextMenuSource from "../../../.ladle/catalog/examples/context-menu.tsx?raw";

export default { title: "components/Context menu" };

export function Overview() {
  return (
    <CatalogPage id="context-menu">
      <Guide
        use={[
          "The same actions as a row's Actions button, on right-click.",
          "On a phone, the same actions as a sheet when a row is held down.",
        ]}
        avoid={[
          "The only way to reach an action: add a visible control, such as a Dropdown menu button.",
          "Choosing a value in a form: use Select.",
          "Controls to change several things at once: use Popover.",
        ]}
      />
      <Example
        source={contextMenuSource}
        note="Write the actions once, as a component that takes surface. Use it for the right-click menu and for the Actions button, so the two cannot differ. Right-click the row, or press the button."
      >
        <ContextMenuExample />
      </Example>
      <Section
        title="Open"
        note="A right-click opens the menu at the pointer. On a phone it opens as a sheet from the bottom, the same one a Dropdown menu uses. Choose Phone above to see it."
      >
        <Frames story="components--context-menu--open" height={300} />
      </Section>
      <Section
        title="How it opens"
        note="ResponsiveContextMenu picks the way from the window. Below 768 px wide it uses the press and the sheet. A wider window uses the right-click menu."
      >
        <Facts
          columns={["Where", "How a person opens it"]}
          rows={[
            ["Mouse", "Right-click the row. The menu opens at the pointer."],
            [
              "Phone",
              "Hold the row for half a second (500 ms). The row lifts a little and the sheet opens. Moving more than 10 px, or scrolling, cancels the press.",
            ],
            [
              "Touch screen in a wide window",
              "Hold the row for 0.7 seconds. The menu opens at the finger.",
            ],
          ]}
        />
      </Section>
      <Section
        title="Every action needs a visible control"
        note="Nothing on screen tells a person that a row has a context menu, and touch and keyboard users may never find it. Every action in it must also be reachable from something visible, such as the Actions button in the example."
      >
        <Facts
          columns={["Who", "How they reach the action"]}
          rows={[
            ["Mouse", "Right-click, or the visible button."],
            ["Touch", "Hold on a phone, or the visible button."],
            ["Keyboard", "Tab to the visible button, then Return."],
          ]}
        />
      </Section>
      <Section
        title="In the desktop app"
        note="Desktop builds (including macOS) render Omnyo's custom glass HTML context menus in-app at the pointer. Electron's native menu is used only for editable text inputs/spellcheck and external in-app browser pages."
      >
        <Facts
          columns={["Surface", "Menu used"]}
          rows={[
            [
              "In-app UI, links, images, video, selections",
              "Custom Omnyo glass menu.",
            ],
            [
              "Text inputs and editable fields",
              "Native edit and spellcheck menu.",
            ],
            ["External in-app browser pages", "Native browser context menu."],
          ]}
        />
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["ArrowUp or ArrowDown", "Moves between the items."],
            ["Return or Space", "Runs the item that has focus."],
            ["ArrowRight", "Opens a submenu. ArrowLeft closes it."],
            ["Esc", "Closes the menu."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

/** A right-click, sent to the row, so the menu opens by its real path. */
export function Open() {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const row = host.current?.querySelector('[role="group"]');

      if (row === null || row === undefined) return;
      const box = row.getBoundingClientRect();

      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: box.left + 40,
          clientY: box.bottom - 8,
        }),
      );
    });

    return () => window.cancelAnimationFrame(frame);
  }, []);

  return (
    <FrameBody>
      <div ref={host}>
        <ContextMenuExample />
      </div>
    </FrameBody>
  );
}
