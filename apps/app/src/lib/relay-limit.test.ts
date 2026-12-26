import { expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import { observeRelayLimit } from "./relay-limit";

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));

it("deduplicates relay notices, leaves normal 429s alone and clears the block on recovery", async () => {
  const reset = new Date(Date.now() + 86400000).toISOString();

  const reply = (limit: string, status = 200) =>
    new Response("original", {
      status,
      headers: { "x-omnyo-relay-reset": reset, "x-omnyo-relay-limit": limit },
    });

  observeRelayLimit(new Response("", { status: 429 }));
  observeRelayLimit(reply("blocked", 200));
  expect(appToast.error).not.toHaveBeenCalled();

  for (const n of ["80", "80", "95", "80"]) observeRelayLimit(reply(n));
  expect(appToast.warning).toHaveBeenCalledTimes(2);
  const blocked = reply("blocked", 429);
  observeRelayLimit(blocked);
  observeRelayLimit(blocked);
  expect(appToast.error).toHaveBeenCalledTimes(1);
  expect(await blocked.text()).toBe("original");
  observeRelayLimit(new Response("ok"));
  expect(appToast.dismiss).toHaveBeenCalledWith("monthly-relay-limit");
});
