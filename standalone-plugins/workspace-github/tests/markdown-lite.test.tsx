// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Markdown } from "@omnyo/plugin-sdk/app";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";

afterEach(cleanup);

const GFM_TABLE_AND_LINKS = `This PR contains updates:

| Package | Change | [Age](https://docs.renovatebot.com/merge-confidence/) |
|---|---|---|
| [next](https://nextjs.org) | \`16.4.5\` → \`16.4.6\` | ok |

- [x] Ready
- [ ] Pending
`;

function renderMarkdown(content: string, className?: string) {
  const Surface = () => <Markdown content={content} className={className} />;

  return renderSlot({ component: Surface }, {}).container;
}

it("delegates GitHub Markdown (GFM tables, task lists, and links) to host SDK Markdown", () => {
  const container = renderMarkdown(GFM_TABLE_AND_LINKS, "text-sm");
  const node = container.querySelector('[data-testid="omnyo-markdown"]');

  expect(node).not.toBeNull();
  expect(node?.className).toBe("text-sm");
  expect(node?.textContent).toContain("| Package | Change |");
  expect(node?.textContent).toContain("https://docs.renovatebot.com/merge-confidence/");
  expect(node?.textContent).toContain("- [x] Ready");
});

it("passes raw content to host SDK Markdown without injecting unescaped script DOM", () => {
  const container = renderMarkdown(
    '<script>window.hacked = 1</script>[click](javascript:alert(1)) <a href="https://example.com">safe</a>',
  );

  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("a")).toBeNull();
  expect(container.querySelector('[data-testid="omnyo-markdown"]')?.textContent).toContain(
    "https://example.com",
  );
});
