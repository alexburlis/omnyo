import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderSlot, type PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import type { CanvasRpcContract } from "../contract.ts";
import type { CanvasAccessResult } from "../access-contract.ts";
import { ProjectCanvasHeader } from "../components/project-header.tsx";
import { team } from "./caller.ts";

const projectId = "p10-share-panel";

const canvasName = "Rail spaces wireframes";

const agentLine = "People you add can also use it from their own agents, with the same access.";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ workspaceName: "Northwind Studio", members: team })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Header() {
  return (
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <ProjectCanvasHeader subPath={projectId} />
    </CompactViewportOverrideProvider>
  );
}

function fixture({
  visibility = "private",
  member = false,
  failure = null,
}: {
  visibility?: "private" | "team";
  member?: boolean;
  failure?: string | null;
} = {}) {
  let error = failure;

  let access: CanvasAccessResult = {
    projectId,
    ownerUserId: "local-owner",
    ownerName: "Riley Chen",
    visibility,
    teamLevel: "edit",
    people: [],
    peopleCount: visibility === "private" ? 1 : 3,
    level: member ? "edit" : "owner",
    roster: member ? null : team,
  };

  type SharingContract = Pick<
    CanvasRpcContract,
    "project.info" | "access.viewer" | "access.get" | "access.set"
  >;

  const rpc: PluginRpcTestHandlers<SharingContract> = {
    "project.info": () => ({ name: canvasName }),
    "access.viewer": () =>
      member ? { userId: "u_priya", role: "member" } : { userId: "local-owner", role: "owner" },
    "access.get": () => access,
    "access.set": (input) => {
      if (error !== null) throw new Error(error);

      const people =
        input.visibility === "people"
          ? (input.members ?? []).map((grant) => {
              const person = team.find((entry) => entry.userId === grant.userId);

              if (person === undefined) throw new Error("Unknown fixture teammate");

              return {
                userId: person.userId,
                displayName: person.displayName,
                handle: person.handle,
                avatarUrl: person.avatarUrl,
                level: grant.level,
              };
            })
          : [];

      access = {
        ...access,
        visibility: input.visibility,
        teamLevel: input.teamLevel ?? access.teamLevel,
        people,
        peopleCount: input.visibility === "team" ? 3 : people.length + 1,
      };

      return access;
    },
  };

  const view = renderSlot<Record<string, never>, SharingContract>(
    { component: Header },
    {},
    { pluginId: "canvas", rpc },
  );

  return {
    view,
    writes: () => view.rpcCalls.filter((call) => call.method === "access.set"),
    failWith: (message: string | null) => {
      error = message;
    },
  };
}

type Fixture = ReturnType<typeof fixture>;

async function openPanel(test: Fixture, audience = "Audience: only you") {
  fireEvent.click(await test.view.findByRole("button", { name: audience }));

  return screen.findByRole("dialog", { name: `Share ${canvasName}` });
}

async function chooseTeam(test: Fixture) {
  const panel = await openPanel(test);
  fireEvent.click(within(panel).getByRole("radio", { name: /Everyone in Northwind Studio/u }));

  return screen.findByRole("alertdialog", { name: "Confirm sharing" });
}

it("names everyone gaining team edit access and lets the owner cancel without a write", async () => {
  const test = fixture();
  const sheet = await chooseTeam(test);
  expect(within(sheet).getByRole("heading", { name: "Share with Northwind Studio?" })).toBeTruthy();
  expect(sheet.textContent).toContain("Only you → Everyone in Northwind Studio");
  expect(sheet.textContent).toContain(
    `Priya Shah and Sam Ortiz will be able to see and edit “${canvasName}”.`,
  );
  expect(sheet.textContent).toContain("Priya Shah can edit");
  expect(sheet.textContent).toContain("Sam Ortiz can edit");
  expect(sheet.textContent).toContain(agentLine);
  expect(test.writes()).toEqual([]);
  expect(test.view.getByLabelText("Audience: only you")).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(screen.queryByRole("alertdialog", { name: "Confirm sharing" })).toBeNull(),
  );
  expect(test.writes()).toEqual([]);
  expect(test.view.getByLabelText("Audience: only you")).toBeTruthy();
});

it("sends the exact team grant only after confirmation and updates the header", async () => {
  const test = fixture();
  const sheet = await chooseTeam(test);
  expect(test.writes()).toEqual([]);
  fireEvent.click(within(sheet).getByRole("button", { name: "Share with Northwind Studio" }));
  await test.view.findByRole("button", { name: "Audience: everyone in Northwind Studio" });
  expect(test.writes()).toEqual([
    { method: "access.set", input: { projectId, visibility: "team", teamLevel: "edit" } },
  ]);
  expect(screen.queryByRole("alertdialog", { name: "Confirm sharing" })).toBeNull();
});

it("keeps a rejected confirmation open with the server message and the same choice for retry", async () => {
  const test = fixture({ failure: "Sharing could not be saved." });
  const sheet = await chooseTeam(test);
  fireEvent.click(within(sheet).getByRole("button", { name: "Share with Northwind Studio" }));
  const alert = await within(sheet).findByRole("alert");
  expect(alert.textContent).toBe("Sharing could not be saved.");
  expect(screen.getByRole("alertdialog", { name: "Confirm sharing" })).toBe(sheet);
  expect(test.view.getByLabelText("Audience: only you")).toBeTruthy();
  expect(test.writes()).toHaveLength(1);
  test.failWith(null);
  fireEvent.click(within(sheet).getByRole("button", { name: "Share with Northwind Studio" }));
  await test.view.findByRole("button", { name: "Audience: everyone in Northwind Studio" });
  expect(test.writes()).toEqual(
    Array.from({ length: 2 }, () => ({
      method: "access.set",
      input: { projectId, visibility: "team", teamLevel: "edit" },
    })),
  );
});

it("selects one teammate by name and sends only that person's explicit edit grant", async () => {
  const test = fixture();
  const panel = await openPanel(test);
  fireEvent.click(within(panel).getByRole("radio", { name: /Specific people…/u }));
  const search = within(panel).getByPlaceholderText("Add people by name");
  fireEvent.change(search, { target: { value: "Priya" } });
  fireEvent.click(await within(panel).findByRole("button", { name: /Priya Shah/u }));
  expect(within(panel).getByRole("button", { name: "Remove Priya Shah" })).toBeTruthy();
  expect(test.writes()).toEqual([]);
  fireEvent.click(within(panel).getByRole("button", { name: "Share with Priya Shah…" }));
  const sheet = await screen.findByRole("alertdialog", { name: "Confirm sharing" });
  expect(within(sheet).getByRole("heading", { name: "Share with Priya Shah?" })).toBeTruthy();
  expect(sheet.textContent).toContain("Priya Shah can edit");
  expect(sheet.textContent).not.toContain("Sam Ortiz can edit");
  expect(test.writes()).toEqual([]);
  fireEvent.click(within(sheet).getByRole("button", { name: "Share" }));
  await test.view.findByRole("button", { name: "Audience: 2 people" });
  expect(test.writes()).toEqual([
    {
      method: "access.set",
      input: { projectId, visibility: "people", members: [{ userId: "u_priya", level: "edit" }] },
    },
  ]);
});

it("confirms narrowing to private and names everyone losing access before saving", async () => {
  const test = fixture({ visibility: "team" });
  const panel = await openPanel(test, "Audience: everyone in Northwind Studio");
  fireEvent.click(within(panel).getByRole("radio", { name: /Only you/u }));
  const sheet = await screen.findByRole("alertdialog", { name: "Confirm sharing" });
  expect(
    within(sheet).getByRole("heading", { name: `Make “${canvasName}” private?` }),
  ).toBeTruthy();
  expect(sheet.textContent).toContain(
    `Priya Shah and Sam Ortiz will no longer be able to open “${canvasName}”.`,
  );
  expect(sheet.textContent).toContain("Priya Shah loses access");
  expect(sheet.textContent).toContain("Sam Ortiz loses access");
  expect(test.writes()).toEqual([]);
  fireEvent.click(within(sheet).getByRole("button", { name: "Make private" }));
  await test.view.findByRole("button", { name: "Audience: only you" });
  expect(test.writes()).toEqual([
    { method: "access.set", input: { projectId, visibility: "private" } },
  ]);
});

it("shows a read-only audience summary and no Share action to Priya", async () => {
  const test = fixture({ visibility: "team", member: true });
  fireEvent.click(
    await test.view.findByRole("button", { name: "Audience: everyone in Northwind Studio" }),
  );
  const summary = await screen.findByRole("dialog");
  expect(
    within(summary).getByRole("heading", { name: `Who can open “${canvasName}”` }),
  ).toBeTruthy();
  expect(summary.textContent).toContain("Riley Chen owns this canvas.");
  expect(summary.textContent).toContain("Everyone in Northwind Studio can edit it.");
  expect(summary.textContent).toContain("Only Riley Chen can change who can open it.");
  expect(within(summary).queryByRole("radio")).toBeNull();
  expect(within(summary).queryByRole("textbox")).toBeNull();
  expect(test.view.queryByRole("button", { name: `Share ${canvasName}` })).toBeNull();
  expect(test.writes()).toEqual([]);
});

it("opens nothing and writes nothing when the owner chooses the current audience", async () => {
  const test = fixture();
  const panel = await openPanel(test);
  fireEvent.click(within(panel).getByRole("radio", { name: /Only you/u }));
  expect(screen.queryByRole("alertdialog", { name: "Confirm sharing" })).toBeNull();
  expect(test.writes()).toEqual([]);
});

it("opens the same sharing panel from the desktop Share action", async () => {
  const test = fixture();
  fireEvent.click(await test.view.findByRole("button", { name: `Share ${canvasName}` }));
  const panel = await screen.findByRole("dialog", { name: `Share ${canvasName}` });
  expect(within(panel).getByRole("radio", { name: /Only you/u })).toBeTruthy();
  expect(test.writes()).toEqual([]);
});
