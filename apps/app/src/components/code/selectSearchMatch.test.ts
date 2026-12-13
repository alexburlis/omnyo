// @vitest-environment jsdom
import { it, expect } from "vitest";
import { selectSearchMatch } from "./selectSearchMatch";

it("selects the exact match across token boundaries after an emoji", () => {
  const line = document.createElement("div");
  line.innerHTML = "<span>😀AB</span><span>CDEF</span>";
  document.body.append(line);

  try {
    selectSearchMatch(line, { column: 4, length: 3 });
    expect(document.getSelection()?.toString()).toBe("BCD");
  } finally {
    line.remove();
  }
});
