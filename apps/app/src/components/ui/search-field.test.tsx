// @vitest-environment jsdom
import { createRef, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SearchField } from "@omnyo/shared-ui/search-field";

afterEach(cleanup);

function Filter({
  initial = "",
  ...props
}: { initial?: string } & Partial<Parameters<typeof SearchField>[0]>) {
  const [value, setValue] = useState(initial);

  return (
    <SearchField
      aria-label="Filter branches"
      value={value}
      onValueChange={setValue}
      {...props}
    />
  );
}

function field(role = "searchbox") {
  return screen.getByRole<HTMLInputElement>(role, { name: "Filter branches" });
}

it("clears from its button and takes focus back", () => {
  render(<Filter initial="feat" />);

  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

  expect(field().value).toBe("");
  expect(document.activeElement).toBe(field());
  expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
});

it("leaves Escape to the surface around it unless asked", () => {
  const onSurfaceKey = vi.fn();

  const { rerender } = render(
    <div onKeyDown={onSurfaceKey}>
      <Filter initial="feat" />
    </div>,
  );

  fireEvent.keyDown(field(), { key: "Escape" });
  expect(field().value).toBe("feat");
  expect(onSurfaceKey).toHaveBeenCalledTimes(1);

  rerender(
    <div onKeyDown={onSurfaceKey}>
      <Filter initial="feat" clearOnEscape />
    </div>,
  );

  fireEvent.keyDown(field(), { key: "Escape", isComposing: true });
  expect(field().value).toBe("feat");
  expect(onSurfaceKey).toHaveBeenCalledTimes(2);

  fireEvent.keyDown(field(), { key: "Escape" });
  expect(field().value).toBe("");
  expect(onSurfaceKey).toHaveBeenCalledTimes(2);

  fireEvent.keyDown(field(), { key: "Escape" });
  expect(onSurfaceKey).toHaveBeenCalledTimes(3);
});

it("lets its owner handle a key first", () => {
  render(
    <Filter
      initial="feat"
      clearOnEscape
      onKeyDown={(event) => event.preventDefault()}
    />,
  );

  fireEvent.keyDown(field(), { key: "Escape" });
  expect(field().value).toBe("feat");
});

it("passes combobox props, the ref and the busy state to the input", () => {
  const ref = createRef<HTMLInputElement>();
  render(
    <Filter
      ref={ref}
      role="combobox"
      aria-expanded
      aria-controls="results"
      busy
    />,
  );

  expect(ref.current).toBe(field("combobox"));
  expect(field("combobox").getAttribute("aria-controls")).toBe("results");
  expect(field("combobox").getAttribute("aria-busy")).toBe("true");
});
