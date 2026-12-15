// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RowTrailing } from "../../../../../standalone-plugins/chat-topics/components/row-rail";

vi.mock("@omnyo/plugin-sdk/app", () => ({
  experimental_Icon: ({ name }: { name: string }) => <svg data-icon={name} />,
}));

const AT = Date.UTC(2026, 0, 1);

afterEach(cleanup);

describe("Agents row trailing edge", () => {
  it.each(["need", "run", "blk", "failed", "stop"] as const)(
    "shows the %s mark in place of the age",
    (mark) => {
      const html = render(<RowTrailing mark={mark} at={AT} />).container
        .innerHTML;

      expect(html).toContain(`data-dot="${mark}"`);
      expect(html).not.toContain("<time");
    },
  );

  it.each([null, "idle", "done", "que", "ext"] as const)(
    "shows the age when the state is %s",
    (mark) => {
      const html = render(<RowTrailing mark={mark} at={AT} />).container
        .innerHTML;

      expect(html).toContain("<time");
      expect(html).not.toContain("data-dot");
    },
  );
});
