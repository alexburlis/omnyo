// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { PluginContext } from "@/components/plugin/plugin-context";
import { setPluginErrorReporter } from "./plugin-request-error";
import { usePluginResource } from "./plugin-resource";
import { callPluginRpc } from "./plugin-sdk-hooks";
import { teamChatStartupRead } from "../../../../plugins/team-chat/app/state";

it("keeps Team Chat mentions pending across prolonged startup without a terminal report", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retryDelay: 1 } },
  });

  const report = vi.fn();

  setPluginErrorReporter(report);
  onTestFinished(() => {
    setPluginErrorReporter(undefined);
    client.clear();
  });

  let attempts = 0;

  const read = async () =>
    ++attempts <= 8
      ? Response.json(
          {
            ok: false,
            error: { code: "plugin_starting", message: "Starting" },
          },
          { status: 503 },
        )
      : Response.json({ ok: true, result: "mention" });

  const view = renderHook(
    () =>
      usePluginResource({
        key: ["team-chat", "attention"],
        load: () =>
          callPluginRpc(
            read,
            "team-chat",
            "attention.list",
            {},
            teamChatStartupRead,
          ),
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <PluginContext.Provider value="team-chat">
            {children}
          </PluginContext.Provider>
        </QueryClientProvider>
      ),
    },
  );

  onTestFinished(() => view.unmount());
  await waitFor(() => expect(view.result.current.status).toBe("success"));
  expect(view.result.current.data).toBe("mention");
  expect(attempts).toBe(9);
  expect(report).not.toHaveBeenCalled();
});
