// @vitest-environment jsdom
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AskAboutReply } from "./private-selection.js";

const plugins = vi.hoisted(() => ({ list: vi.fn(), callRpc: vi.fn() }));

vi.mock("@omnyo/plugin-sdk/app", () => ({ useSdk: () => ({ plugins }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("reviews exactly one selected passage and retries with the same worker key", async () => {
  const operationKey = "b650df77-c965-4ad9-8094-6a6f69bf492a";

  const view = {
    operationKey,
    status: "preview",
    recipient: "Reviewer",
    destination: "Private Side Chat",
    excerpt: "Only this",
    result: null,
  };

  plugins.list.mockResolvedValue({
    plugins: [
      { id: "side-chat", official: true, status: "running", enabled: true },
    ],
  });
  plugins.callRpc
    .mockResolvedValueOnce({ selectionKey: operationKey })
    .mockResolvedValueOnce(view)
    .mockRejectedValueOnce(new Error("lost acknowledgement"))
    .mockResolvedValueOnce({
      ...view,
      status: "complete",
      result: "Reviewed once",
    });
  render(
    <AskAboutReply
      sourceThreadId="source"
      sourceSeqEnd={8}
      text={"Outside. Only this. Outside."}
    />,
  );
  fireEvent.click(screen.getByText("Ask about selection"));

  const box = screen.getByLabelText(
    "Select a passage from the reply",
  ) as HTMLTextAreaElement;

  box.focus();
  box.setSelectionRange(9, 18);
  fireEvent.select(box);
  fireEvent.click(screen.getByText("Review selection"));
  await screen.findByText("Reviewer · Private Side Chat");
  expect(screen.getByText("Only this")).toBeTruthy();
  expect(plugins.callRpc.mock.calls[0]?.[0].input).toEqual({
    sourceThreadId: "source",
    sourceSeqEnd: 8,
    anchorText: "Only this",
    protectedReply: true,
  });
  const create = plugins.callRpc.mock.calls[0]?.[0].outputSchema;
  const receipt = plugins.callRpc.mock.calls[1]?.[0].outputSchema;
  const created = { selectionKey: operationKey };

  expect(create.parse(created)).toEqual(created);
  expect(() => create.parse({ selectionKey: "unknown" })).toThrow();
  expect(() => create.parse({ ...created, other: true })).toThrow();
  expect(receipt.parse(view)).toEqual(view);

  for (const invalid of [
    null,
    { ...view, operationKey: "invalid" },
    { ...view, status: "sent" },
    { ...view, result: 1 },
    { ...view, other: true },
    { ...view, recipient: undefined },
  ])
    expect(() => receipt.parse(invalid)).toThrow();

  const question = "How?";
  fireEvent.change(screen.getByLabelText("Question"), {
    target: { value: question },
  });
  fireEvent.click(screen.getByText("Ask privately"));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByText("Ask privately"));
  await screen.findByText("Reviewed once");
  expect(plugins.callRpc.mock.calls.slice(-2).map(([v]) => v.input)).toEqual([
    { operationKey, question },
    { operationKey, question },
  ]);
});
