// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { OmnyoRealtimeSubscribeArgsUnion } from "@omnyo/sdk/browser";
import { MemoryRouter } from "react-router-dom";
import { RouteNavigationProvider } from "./app-route-anchor";
import {
  buildMessageDirectiveRegistry,
  MessageDirectiveRegistryProvider,
} from "./markdown-message-directives";
import { loadCodexApp } from "@/test/fixtures/codex-app";
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";

const path = "/host/thread-storage/thr_example/column-alignment.pdf";

const output = `:codex-file-citation{path="${path}" purpose="output"}`;

const app = await loadPluginApp(loadCodexApp);

const registry = buildMessageDirectiveRegistry(
  app.messageDirectives.map((entry) => ({
    ...entry,
    pluginId: "provider-codex",
    generation: 1,
  })),
);

function Reply({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <TooltipProvider>
      <MemoryRouter>
        <RouteNavigationProvider>
          <MessageDirectiveRegistryProvider registry={registry}>
            <ConversationMessageContent
              role="assistant"
              turnGit={null}
              attachments={null}
              id="msg_1"
              threadId="thr_example"
              turnId="turn_1"
              streaming={streaming}
              showActions={false}
              text={text}
              timestamp={0}
            />
          </MessageDirectiveRegistryProvider>
        </RouteNavigationProvider>
      </MemoryRouter>
    </TooltipProvider>
  );
}

function display(text: string, streaming = false) {
  let hostId = "host_a";
  const moves = new Set<() => void>();

  const view = renderSlot(
    { component: Reply },
    { text, streaming },
    {
      sdk: {
        subscribe: (options: OmnyoRealtimeSubscribeArgsUnion) => {
          if (options.event !== "thread:changed") return () => {};

          const notify = () => {
            options.callback({
              type: "changed",
              entity: "thread",
              id: "thr_example",
              changes: ["environment-changed"],
            });
          };

          moves.add(notify);

          return () => {
            moves.delete(notify);
          };
        },
        threads: {
          storageLocation: async ({ threadId }) => ({
            hostId,
            storageRootPath: "/host/thread-storage/" + threadId,
          }),
        },
        hosts: {
          pathsExist: async ({ paths }) => ({
            existence: Object.fromEntries(
              paths.map((p) => [p, !p.endsWith("gone.pdf")]),
            ),
          }),
        },
      },
    },
  );

  return Object.assign(view, {
    moveTo(nextHostId: string) {
      hostId = nextHostId;

      for (const notify of moves) notify();
    },
  });
}

afterEach(cleanup);

describe("Codex file citations", () => {
  it("renders saved standalone outputs as separate file cards on the thread host", async () => {
    const view = display(
      `**Test fixture**\n\n${output}\n\n${output.replace(".pdf", ".json")}`,
    );

    const links = await view.findAllByRole("link");
    await waitFor(() => expect(view.getAllByRole("link")).toHaveLength(2));
    expect(
      view.container.querySelectorAll("[data-slot=attachment-chip]"),
    ).toHaveLength(2);
    fireEvent.click(links[0]!);
    expect(view.navigateCalls).toContainEqual(
      expect.objectContaining({
        method: "experimental_openFilePreview",
        options: expect.objectContaining({
          target: { kind: "host", hostId: "host_a", path },
        }),
      }),
    );
  });

  it("opens a mounted citation on the new host after a chat move", async () => {
    const view = display(output);
    await view.findByRole("link");
    act(() => view.moveTo("host_b"));
    await waitFor(() => {
      expect(view.sdkCalls).toContainEqual({
        method: "hosts.pathsExist",
        args: [expect.objectContaining({ hostId: "host_b", paths: [path] })],
      });
    });
    fireEvent.click(await view.findByRole("link"));
    expect(view.navigateCalls).toContainEqual(
      expect.objectContaining({
        method: "experimental_openFilePreview",
        options: expect.objectContaining({
          target: { kind: "host", hostId: "host_b", path },
        }),
      }),
    );
  });

  it("keeps punctuation, multiple outputs, emphasis and following prose in one paragraph", async () => {
    const view = display(
      `See **${output}**, then ${output.replace(".pdf", " two.pdf")} here.`,
    );

    await waitFor(() => expect(view.getAllByRole("link")).toHaveLength(2));
    const paragraph = view.container.querySelector("p")!;
    expect(paragraph.textContent).toBe(
      "See column-alignment.pdf, then column-alignment two.pdf here.",
    );
    expect(paragraph.querySelector("strong a")).toBeTruthy();
    expect(
      paragraph.querySelector("div, [data-slot=attachment-chip]"),
    ).toBeNull();
  });

  it.each([
    output.replace("output", "source"),
    output.replace(' purpose="output"', ""),
    output.replace("output", "other"),
    `- ${output}`,
    `> ${output}`,
    `| File |\n|---|\n| ${output} |`,
    `# ${output}`,
    `${output}.\nStill here`,
  ])(
    "keeps non-standalone or non-output citations inline: %s",
    async (text) => {
      const view = display(text);
      await view.findByRole("link");
      expect(
        view.container.querySelector("[data-slot=attachment-chip]"),
      ).toBeNull();
    },
  );

  it("keeps a streaming output inline until the paragraph settles", async () => {
    const view = display(output.slice(0, -2), true);
    expect(view.queryByRole("link")).toBeNull();
    view.rerender(<Reply text={output} streaming />);
    await view.findByRole("link");
    expect(
      view.container.querySelector("[data-slot=attachment-chip]"),
    ).toBeNull();
    view.rerender(<Reply text={output + " is ready."} streaming />);
    expect(view.container.querySelector("p")?.textContent).toBe(
      "column-alignment.pdf is ready.",
    );
    view.rerender(<Reply text={output + " is ready."} />);
    expect(
      view.container.querySelector("[data-slot=attachment-chip]"),
    ).toBeNull();
    expect(view.getAllByRole("link")).toHaveLength(1);
  });

  it("promotes a completed standalone output only once", async () => {
    const view = display(output, true);
    await view.findByRole("link");
    view.rerender(<Reply text={output} />);
    expect(
      view.container.querySelectorAll("[data-slot=attachment-chip]"),
    ).toHaveLength(1);
    expect(view.getAllByRole("link")).toHaveLength(1);
  });

  it("preserves source text and paths with spaces on Windows", async () => {
    const sourcePath = "C:\\work\\résumé 2.pdf";

    const view = display(
      "From " +
        output.replace(path, sourcePath).replace("output", "source") +
        ".",
    );

    const link = await view.findByRole("link");
    expect(link.getAttribute("title")).toBe(sourcePath);
    expect(view.container.querySelector("p")?.textContent).toBe(
      "From résumé 2.pdf.",
    );
  });

  it("keeps a completed paragraph separate from a changing tail", async () => {
    const view = display(output + "\n\nNext paragraph.\nMore text", true);

    await view.findByRole("link");
    expect(
      view.container.querySelectorAll("[data-slot=attachment-chip]"),
    ).toHaveLength(1);
    expect(view.container.textContent).toContain("Next paragraph.");
  });

  it("preserves Markdown punctuation inside a streaming filename", async () => {
    const filename = "notes_[draft] (v2).pdf";

    const view = display(
      "From " + output.replace("column-alignment.pdf", filename) + ".",
      true,
    );

    expect((await view.findByRole("link")).textContent).toBe(filename);
  });

  it("disables missing files", async () => {
    const view = display(output.replace("column-alignment.pdf", "gone.pdf"));
    await view.findByText(/file unavailable/);
    expect(view.queryByRole("link")).toBeNull();
  });

  it.each([
    "`" + output + "`",
    "```\n" + output + "\n```",
    "\\" + output,
    output.slice(0, -1),
    ":" + output,
    "See :" + output,
    output.replace("citation{", "citation[label]{"),
    output.replace(path, "../outside.pdf"),
    output.replace(path, "https://example.com/a.pdf"),
    output.replace(path, "/tmp/../outside.pdf"),
    output.replace(path, "/tmp/\ud800.pdf"),
    output.replace(path, ""),
    output.replace("codex-file-citation", "unknown"),
    output.replace("purpose", 'mode="live" purpose'),
  ])("leaves examples and unsupported paths inert: %s", (text) => {
    const view = display(text);
    expect(view.container.textContent).toContain(
      text.includes("unknown") ? "unknown" : "codex-file-citation",
    );
    expect(view.sdkCalls).toHaveLength(0);
    expect(view.queryByRole("link")).toBeNull();
  });

  it("never nests a file link inside an authored link", () => {
    const view = display(`[**${output}**](https://example.com)`);
    expect(view.getAllByRole("link")).toHaveLength(1);
    expect(view.sdkCalls).toHaveLength(0);
    expect(view.getByRole("link").textContent).toBe(output);
  });
});
