// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LunaRoutingView, LunaRoutingPanel } from "./luna-routing-panel.js";
import { routingFixture } from "./luna-routing-fixture.js";

afterEach(cleanup);

it("does not connect a sample to a dispatch action", () => {
  render(<LunaRoutingPanel scope={null} />);
  expect(screen.getByText(/Sample only/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("names an exact rule and action revision before invocation", async () => {
  const f = routingFixture("act", Date.now());

  try {
    render(<LunaRoutingView call={f.call} />);
    const run = await screen.findByText("Run ci once");
    expect(
      screen.getAllByText(
        /Revision 1 · diagnose · Action revision 1 · investigate/,
      ).length,
    ).toBeGreaterThan(0);
    expect(f.sent).toHaveLength(0);
    fireEvent.click(run);
    await screen.findByText("Refresh status");
    expect(f.sent.map((item) => item.kind)).toEqual(["ci"]);
  } finally {
    f.close();
  }
});

it("previews authority separately, asks once and holds a stop until acknowledged", async () => {
  const f = routingFixture("advise", Date.now());

  try {
    render(<LunaRoutingView call={f.call} />);
    const level = await screen.findByLabelText("Preview authority");
    fireEvent.change(level, { target: { value: "coordinate" } });
    fireEvent.click(screen.getByText("Review authority"));
    const save = await screen.findByText("Save authority");
    expect(f.frame.authority.level).toBe("advise");
    expect(screen.getByRole("heading")).toBe(document.activeElement);
    fireEvent.keyDown(save, { key: "Escape" });
    expect(await screen.findByText("Review authority")).toBeTruthy();
    expect(f.frame.authority.level).toBe("advise");
    fireEvent.click(screen.getByText("Review authority"));
    fireEvent.click(await screen.findByText("Save authority"));
    const ask = await screen.findByText("Ask Triage once");
    expect(screen.getByRole("status").textContent).toContain("No work started");
    expect(screen.getByText("Read check attempt 2")).toBeTruthy();
    expect(f.sent).toEqual([]);
    fireEvent.keyDown(ask, { key: "Escape" });
    expect(await screen.findByText("Review Triage")).toBeTruthy();
    expect(screen.queryByText("Ask Triage once")).toBeNull();
    fireEvent.click(screen.getByText("Review Triage"));
    fireEvent.click(await screen.findByText("Ask Triage once"));
    fireEvent.click(await screen.findByText("Request stop for Triage"));
    await screen.findByText("Refresh status");
    expect(screen.getByRole("status").textContent).toContain(
      "Waiting for stop confirmation",
    );
    expect(screen.queryByText("Ask Triage once")).toBeNull();
    expect(f.sent).toHaveLength(1);
    expect(f.stops.size).toBe(1);
  } finally {
    f.close();
  }
});

it("shows tied recipients, returns on cancel and keeps only the chosen excerpt visible", async () => {
  const f = routingFixture("coordinate", Date.now());

  try {
    const second = { ...f.peer, id: "build", name: "Build guide" };
    f.frame.peers.push(second);
    f.frame.authority.recipients.push({
      id: second.id,
      name: second.name,
      model: second.model,
      hostId: second.hostId,
    });
    render(<LunaRoutingView call={f.call} />);
    fireEvent.click(await screen.findByText("Review Build guide"));
    const button = await screen.findByText("Ask Build guide once");
    fireEvent.keyDown(button, { key: "Escape" });
    fireEvent.click(await screen.findByText("Review Triage"));
    expect(await screen.findByText("Ask Triage once")).toBeTruthy();
    expect(f.charges.size).toBe(0);
    expect(f.frame.authority.preferred).toBeNull();
  } finally {
    f.close();
  }
});
