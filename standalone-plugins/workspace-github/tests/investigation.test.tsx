// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InvestigationPanel, type InvestigationView } from "../components/investigation.js";

afterEach(cleanup);

const base = {
  head: "a".repeat(40),
  project: "Web",
  bot: "Reviewer",
  repo: "acme/web",
  prNumber: 10,
  checks: [
    {
      name: "web-test",
      attempt: 2,
      revision: "v1",
      url: "https://github.com/acme/web/actions/runs/4",
    },
  ],
};

const review = {
  decisionId: "review",
  host: "Host",
  model: "model",
  reads: 2,
  wallMs: 10000,
  destination: "Private detail",
};

const result: InvestigationView = {
  ...base,
  kind: "report",
  historical: false,
  canShare: true,
  report: {
    observed: "Missing fixture",
    likelyCause: "Incorrect setup",
    uncertainty: "Log only",
    next: "Check setup",
    classification: "CI configuration",
    reproduction: { kind: "skipped", reason: "Needs a write" },
  },
  edit: {
    ...review,
    decisionId: "fix",
    checkout: "/isolated",
    files: ["fixture.json"],
    tests: [["test"]],
    retain: "Private files",
  },
};

it("keeps a report after Escape or refusal, restores focus and opens Work only on request", async () => {
  const onAction = vi.fn(async () => {});
  render(<InvestigationPanel view={result} onAction={onAction} />);
  expect(screen.getByText(/Reproduction skipped/)).toBeTruthy();
  const opener = screen.getByRole("button", { name: "Request a local fix" });
  fireEvent.click(opener);
  const title = screen.getByRole("heading", { name: "Allow a local fix?" });
  expect(document.activeElement).toBe(title);
  fireEvent.keyDown(title, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
  fireEvent.click(opener);
  fireEvent.click(screen.getByText("Keep report only"));
  expect(document.activeElement).toBe(opener);
  expect(onAction).not.toHaveBeenCalled();
  expect(screen.getByText(/Missing fixture/)).toBeTruthy();
  fireEvent.click(screen.getByText("Share with Work"));
  await waitFor(() => expect(onAction).toHaveBeenCalledWith({ kind: "preview", head: base.head }));
});

it("drops the old approval on head change and separates review from edit", async () => {
  const onAction = vi.fn(async () => {});
  const { rerender } = render(<InvestigationPanel view={result} onAction={onAction} />);
  fireEvent.click(screen.getByText("Request a local fix"));
  rerender(<InvestigationPanel view={{ ...result, historical: true }} onAction={onAction} />);
  expect(screen.queryByText("Allow local fix")).toBeNull();
  expect(screen.queryByText("Share with Work")).toBeNull();
  const head = "b".repeat(40);
  rerender(<InvestigationPanel view={{ ...result, head }} onAction={onAction} />);
  expect(screen.queryByText(base.head)).toBeNull();
  fireEvent.click(screen.getByText("Request a local fix"));
  expect(screen.getByText(/fixture.json/)).toBeTruthy();
  expect(onAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Allow local fix"));
  await waitFor(() =>
    expect(onAction).toHaveBeenCalledWith({ kind: "fix", decisionId: "fix", head }),
  );
});

it("holds an unavailable route, suppresses duplicate starts and displays literal command outcomes", async () => {
  const onAction = vi.fn(async () => {
    throw new Error("lost");
  });

  const { rerender } = render(
    <InvestigationPanel
      view={{ kind: "held", reason: "Cannot verify read-only access.", recovery: "Check host." }}
      onAction={onAction}
    />,
  );

  expect(screen.queryByText("Investigate once")).toBeNull();
  rerender(
    <InvestigationPanel
      view={{ ...base, kind: "finding", review, evidence: ["Selected log"], checkout: null }}
      onAction={onAction}
    />,
  );
  const button = screen.getByText("Investigate once");
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText(/Outcome unknown/);
  expect(onAction).toHaveBeenCalledTimes(1);
  rerender(
    <InvestigationPanel
      view={{ ...base, kind: "running", mode: "diagnose", destination: "Private detail" }}
      onAction={onAction}
    />,
  );
  expect(screen.getByText(/Investigating/)).toBeTruthy();
  rerender(
    <InvestigationPanel
      view={{
        ...base,
        kind: "patch",
        outcome: "stopped",
        files: ["a"],
        diffDigest: "d",
        tree: "rev",
        retained: "Private files",
        historical: false,
        tests: [{ argv: ["test"], tree: "rev", outcome: "unavailable" }],
      }}
      onAction={onAction}
    />,
  );
  expect(screen.getByText(/unavailable at rev/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("links a verified publication to the original private result", () => {
  render(
    <InvestigationPanel
      view={{
        ...base,
        kind: "patch",
        outcome: "completed",
        files: ["a"],
        diffDigest: "d",
        tree: "rev",
        retained: "Private files",
        historical: false,
        tests: [],
        publication: { number: 87, head: "b".repeat(40) },
      }}
      onAction={vi.fn()}
    />,
  );
  expect(screen.getByRole("link", { name: "Open draft PR #87" }).getAttribute("href")).toBe(
    "https://github.com/acme/web/pull/87",
  );
  expect(screen.queryByText(/Publishing requires/)).toBeNull();
});
