import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import registerTeamChatPlugin from "../server";

const ITEM_ID = "ci_11111111-1111-1111-1111-111111111111";

const OTHER_ITEM_ID = "ci_22222222-2222-2222-2222-222222222222";

const MEMBER = { userId: "user-member", role: "member" as const };

describe("Team Chat Canvas links", () => {
  const disposers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const dispose of disposers.splice(0)) await dispose();
  });

  function setup(result: unknown, error?: Error) {
    const callRpc = vi.fn(async () => {
      if (error) throw error;

      return result;
    });

    const host = createFakePluginHost({
      pluginId: "team-chat",
      sdk: { plugins: { callRpc } },
    });

    disposers.push(() => host.harness.dispose());
    registerTeamChatPlugin(host.api);

    return { host, callRpc };
  }

  it("returns only the authorized item title and opaque standalone link", async () => {
    const { host, callRpc } = setup({
      itemId: ITEM_ID,
      node: { title: "Selected item", body: "Allowed content" },
      parentTitle: "Private parent",
      siblings: ["Private sibling"],
      source: "Private source",
    });

    const link = await host.harness.callRpc(
      "canvas.itemLink",
      { itemId: ITEM_ID },
      {
        experimental_callerUser: MEMBER,
      },
    );

    expect(host.harness.sdk.callsTo("forCaller")).toEqual([[MEMBER]]);
    expect(callRpc).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "canvas",
        method: "item.get",
        input: { itemId: ITEM_ID },
      }),
    );
    expect(link).toEqual({
      itemId: ITEM_ID,
      title: "Selected item",
      url: `/plugins/canvas/p/item/${ITEM_ID}`,
    });
  });

  it("does not return link metadata when Canvas denies access", async () => {
    const { host } = setup(null, new Error("Canvas not found"));
    await expect(
      host.harness.callRpc(
        "canvas.itemLink",
        { itemId: ITEM_ID },
        {
          experimental_callerUser: MEMBER,
        },
      ),
    ).rejects.toThrow("Canvas not found");
  });

  it("rejects projections for a different item and callers without a principal", async () => {
    const { host, callRpc } = setup({
      itemId: OTHER_ITEM_ID,
      node: { title: "Other" },
    });

    await expect(
      host.harness.callRpc(
        "canvas.itemLink",
        { itemId: ITEM_ID },
        {
          experimental_callerUser: MEMBER,
        },
      ),
    ).rejects.toThrow();
    callRpc.mockClear();
    await expect(
      host.harness.callRpc(
        "canvas.itemLink",
        { itemId: ITEM_ID },
        {
          experimental_callerUser: null,
        },
      ),
    ).rejects.toThrow("Authentication required");
    expect(callRpc).not.toHaveBeenCalled();
  });
});
