// @vitest-environment jsdom
import { fireEvent, render } from "@testing-library/react";
import { Switch, SwitchIndicator } from "@omnyo/shared-ui/switch";
import { expect, it, vi } from "vitest";
import { Inline, Stack } from "@omnyo/shared-ui/layout";
import { SPACE } from "@omnyo/shared-ui/design-tokens";

it("applies group spacing to the semantic element and allows local overrides", () => {
  const { container, unmount } = render(
    <Stack gap="row" inset="panel" before="section" asChild>
      <section>
        <Inline className="gap-0">
          <span>Start</span>
          <span>End</span>
        </Inline>
      </section>
    </Stack>,
  );

  const group = container.querySelector("section");

  if (!group) throw new Error("Missing section");
  expect(group).toBe(container.firstElementChild);
  expect([...group.classList]).toEqual(
    expect.arrayContaining([
      "flex-col",
      SPACE.row.gap,
      SPACE.panel.inset,
      SPACE.section.before,
    ]),
  );

  const row = group.firstElementChild;

  if (!row) throw new Error("Missing row");
  expect([...row.classList]).toEqual(
    expect.arrayContaining(["items-center", SPACE.none.gap]),
  );
  expect(row.classList.contains(SPACE.control.gap)).toBe(false);
  unmount();
});

it("keeps a switch row a single accessible button and honors event cancellation", () => {
  const changed = vi.fn();

  const { container, getByRole, unmount } = render(
    <Switch asChild checked onCheckedChange={changed}>
      <button type="button" onClick={(e) => e.preventDefault()}>
        Notifications <SwitchIndicator checked />
      </button>
    </Switch>,
  );

  const row = getByRole("switch", { name: "Notifications", checked: true });

  expect(container.querySelectorAll("button")).toHaveLength(1);
  expect(
    row
      .querySelector('[data-slot="switch-indicator"]')
      ?.getAttribute("aria-hidden"),
  ).toBe("true");
  fireEvent.click(row);
  expect(changed).not.toHaveBeenCalled();
  unmount();
});
