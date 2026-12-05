import { Switch } from "@omnyo/shared-ui/switch";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";
import { Select, SelectTrigger } from "@omnyo/shared-ui/select";
// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@omnyo/shared-ui/tabs";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@omnyo/shared-ui/dropdown-menu";

afterEach(cleanup);

function Segments() {
  const [value, setValue] = useState("first");

  return (
    <SegmentedControl
      value={value}
      onValueChange={setValue}
      ariaLabel="View"
      size="sm"
      options={[
        { value: "first", label: "First" },
        { value: "disabled", label: "Disabled", disabled: true },
        { value: "last", label: "Last" },
      ]}
    />
  );
}

it("keeps small segmented controls keyboard accessible and marks their fill", () => {
  render(<Segments />);
  const group = screen.getByRole("radiogroup", { name: "View" });
  expect(group.hasAttribute("data-on-fill")).toBe(true);
  expect(group.classList.contains("h-6")).toBe(true);
  expect(group.classList.contains("pointer-coarse:h-7")).toBe(true);
  fireEvent.keyDown(screen.getByRole("radio", { name: "First" }), {
    key: "ArrowRight",
  });
  expect(
    screen.getByRole("radio", { name: "Last" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(document.activeElement).toBe(
    screen.getByRole("radio", { name: "Last" }),
  );
});

it("keeps Radix tab semantics while sharing the segmented dimensions", () => {
  render(
    <Tabs defaultValue="one">
      <TabsList size="sm" aria-label="Sections">
        <TabsTrigger value="one">One</TabsTrigger>
        <TabsTrigger value="two">Two</TabsTrigger>
      </TabsList>
      <TabsContent value="one">First page</TabsContent>
      <TabsContent value="two">Second page</TabsContent>
    </Tabs>,
  );
  const list = screen.getByRole("tablist", { name: "Sections" });
  expect(list.hasAttribute("data-on-fill")).toBe(true);
  expect(list.classList.contains("h-6")).toBe(true);
  expect(
    screen.getByRole("tab", { name: "One" }).classList.contains("font-normal"),
  ).toBe(true);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Two" }), { button: 0 });
  expect(
    screen.getByRole("tab", { name: "Two" }).getAttribute("aria-selected"),
  ).toBe("true");
});

it.each([false, true])(
  "puts menu checks in the leading desktop or trailing compact column (%s)",
  async (compact) => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={compact}>
        <DropdownMenu open>
          <DropdownMenuContent>
            <DropdownMenuCheckboxItem checked>Checked</DropdownMenuCheckboxItem>
            <DropdownMenuRadioGroup value="one">
              <DropdownMenuRadioItem value="one">Radio</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </CompactViewportOverrideProvider>,
    );

    for (const role of ["menuitemcheckbox", "menuitemradio"] as const) {
      const row = await screen.findByRole(role);
      const slot = row.querySelector("span.absolute");
      expect(slot?.classList.contains(compact ? "right-2" : "left-2")).toBe(
        true,
      );
      expect(slot?.querySelector('[data-icon="Check"]')).toBeTruthy();
    }
  },
);

it("uses system accent controls without changing the adopted switch geometry", () => {
  render(
    <>
      <Switch checked size="default" aria-label="Enabled" />
      <Checkbox checked="indeterminate" aria-label="Mixed" />
      <RadioGroup defaultValue="one">
        <RadioGroupItem value="one" aria-label="Choice" />
      </RadioGroup>
    </>,
  );
  const toggle = screen.getByRole("switch", { name: "Enabled" });
  expect(
    toggle.classList.contains("data-[state=checked]:bg-(--system-accent)"),
  ).toBe(true);
  expect(toggle.classList.contains("h-[22px]")).toBe(true);
  expect(toggle.classList.contains("w-[38px]")).toBe(true);
  const mixed = screen.getByRole("checkbox", { name: "Mixed" });
  expect(mixed.getAttribute("aria-checked")).toBe("mixed");
  expect(
    mixed.classList.contains(
      "data-[state=indeterminate]:text-(--system-accent-foreground)",
    ),
  ).toBe(true);

  const dots = screen
    .getByRole("radio", { name: "Choice" })
    .querySelectorAll("span");

  expect(
    Array.from(dots).some((dot) =>
      dot.classList.contains("bg-(--system-accent-foreground)"),
    ),
  ).toBe(true);
});

it("supports the small select trigger without passing size to the DOM", () => {
  render(
    <Select>
      <SelectTrigger size="sm" aria-label="Small select">
        Choice
      </SelectTrigger>
    </Select>,
  );
  const trigger = screen.getByRole("combobox", { name: "Small select" });
  expect(trigger.classList.contains("h-6")).toBe(true);
  expect(trigger.classList.contains("pointer-coarse:h-9")).toBe(true);
  expect(trigger.hasAttribute("size")).toBe(false);
});
