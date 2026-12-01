import type {
  ExperimentalDesktopBrowserHostRequest,
  ExperimentalDesktopBrowserScope,
  ExperimentalDesktopBrowserCreateInput,
  ExperimentalDesktopBrowserAcquireInput,
  ExperimentalDesktopBrowserTabRequest,
  ExperimentalDesktopBrowserLeaseRequest,
  ExperimentalDesktopBrowserInstances,
  ExperimentalDesktopBrowserTabs,
  ExperimentalDesktopBrowserCreated,
  ExperimentalDesktopBrowserCapture,
  ExperimentalDesktopBrowserConnection,
  ExperimentalDesktopBrowserLease,
  ExperimentalDesktopBrowserInstanceRequest,
  ExperimentalDesktopBrowserImportCookiesInput,
  ExperimentalDesktopBrowserImportSources,
  ExperimentalDesktopBrowserImportOutcome,
  ExperimentalDesktopBrowserCookieSyncConfigureRequest,
  ExperimentalDesktopBrowserCookieSyncStatus,
  ExperimentalDesktopRendererProfileInput,
  ExperimentalDesktopRendererProfile,
} from "@omnyo/server-contract";
import type { CreateSdkAreaArgs } from "./common.js";

export type {
  ExperimentalDesktopBrowserHostRequest,
  ExperimentalDesktopBrowserScope,
  ExperimentalDesktopBrowserCreateInput,
  ExperimentalDesktopBrowserAcquireInput,
  ExperimentalDesktopBrowserTabRequest,
  ExperimentalDesktopBrowserLeaseRequest,
  ExperimentalDesktopBrowserInstances,
  ExperimentalDesktopBrowserTabs,
  ExperimentalDesktopBrowserCreated,
  ExperimentalDesktopBrowserCapture,
  ExperimentalDesktopBrowserConnection,
  ExperimentalDesktopBrowserLease,
  ExperimentalDesktopBrowserInstanceRequest,
  ExperimentalDesktopBrowserImportCookiesInput,
  ExperimentalDesktopBrowserImportSources,
  ExperimentalDesktopBrowserImportOutcome,
  ExperimentalDesktopBrowserCookieSyncConfigureRequest,
  ExperimentalDesktopBrowserCookieSyncStatus,
  ExperimentalDesktopRendererProfileInput,
  ExperimentalDesktopRendererProfile,
} from "@omnyo/server-contract";

export interface ExperimentalDesktopBrowsersArea {
  profileRenderer(
    input: ExperimentalDesktopRendererProfileInput,
  ): Promise<ExperimentalDesktopRendererProfile>;
  listInstances(
    input: ExperimentalDesktopBrowserHostRequest,
  ): Promise<ExperimentalDesktopBrowserInstances>;
  listTabs(
    input: ExperimentalDesktopBrowserScope,
  ): Promise<ExperimentalDesktopBrowserTabs>;
  createTab(
    input: ExperimentalDesktopBrowserCreateInput,
  ): Promise<ExperimentalDesktopBrowserCreated>;
  acquireControl(
    input: ExperimentalDesktopBrowserAcquireInput,
  ): Promise<ExperimentalDesktopBrowserLease>;
  openConnection(
    input: ExperimentalDesktopBrowserLeaseRequest,
  ): Promise<ExperimentalDesktopBrowserConnection>;
  releaseControl(
    input: ExperimentalDesktopBrowserLeaseRequest,
  ): Promise<{ ok: true }>;
  revealTab(input: ExperimentalDesktopBrowserTabRequest): Promise<{ ok: true }>;
  closeTab(input: ExperimentalDesktopBrowserTabRequest): Promise<{ ok: true }>;
  captureTab(
    input: ExperimentalDesktopBrowserTabRequest,
  ): Promise<ExperimentalDesktopBrowserCapture>;
  listImportSources(
    input: ExperimentalDesktopBrowserInstanceRequest,
  ): Promise<ExperimentalDesktopBrowserImportSources>;
  importCookies(
    input: ExperimentalDesktopBrowserImportCookiesInput,
  ): Promise<ExperimentalDesktopBrowserImportOutcome>;
  cookieSyncStatus(
    input: ExperimentalDesktopBrowserInstanceRequest,
  ): Promise<ExperimentalDesktopBrowserCookieSyncStatus>;
  configureCookieSync(
    input: ExperimentalDesktopBrowserCookieSyncConfigureRequest,
  ): Promise<ExperimentalDesktopBrowserCookieSyncStatus>;
  runCookieSync(
    input: ExperimentalDesktopBrowserInstanceRequest,
  ): Promise<ExperimentalDesktopBrowserCookieSyncStatus>;
  subscribe(
    input: ExperimentalDesktopBrowserScope & {
      onChange: (result: ExperimentalDesktopBrowserTabs) => void;
      onError: (error: Error) => void;
    },
  ): { dispose(): void };
}

export function createDesktopBrowsersArea({
  transport,
}: CreateSdkAreaArgs): ExperimentalDesktopBrowsersArea {
  const api = () => transport.api.v1["desktop-browsers"];

  const listTabs = (input: ExperimentalDesktopBrowserScope) =>
    transport.readJson(api().tabs.$post({ json: input }));

  return {
    profileRenderer: (input) =>
      transport.readJson(api()["profile-renderer"].$post({ json: input })),
    listInstances: (input) =>
      transport.readJson(api().instances.$post({ json: input })),
    listTabs,
    createTab: (input) =>
      transport.readJson(api().create.$post({ json: input })),
    acquireControl: (input) =>
      transport.readJson(api().acquire.$post({ json: input })),
    openConnection: (input) =>
      transport.readJson(api().connection.$post({ json: input })),
    releaseControl: (input) =>
      transport.readJson(api().release.$post({ json: input })),
    revealTab: (input) =>
      transport.readJson(api().reveal.$post({ json: input })),
    closeTab: (input) => transport.readJson(api().close.$post({ json: input })),
    captureTab: (input) =>
      transport.readJson(api().capture.$post({ json: input })),
    listImportSources: (input) =>
      transport.readJson(api()["import-sources"].$post({ json: input })),
    importCookies: (input) =>
      transport.readJson(api()["import-cookies"].$post({ json: input })),
    cookieSyncStatus: (input) =>
      transport.readJson(api()["cookie-sync-status"].$post({ json: input })),
    configureCookieSync: (input) =>
      transport.readJson(api()["cookie-sync-configure"].$post({ json: input })),
    runCookieSync: (input) =>
      transport.readJson(api()["cookie-sync-run"].$post({ json: input })),
    subscribe(input) {
      type PollState =
        | { kind: "polling" }
        | { kind: "scheduled"; timer: ReturnType<typeof setTimeout> }
        | { kind: "disposed" };

      let state: PollState = { kind: "polling" };
      let previous = "";

      const currentState = () => state;

      const scope: ExperimentalDesktopBrowserScope = {
        hostId: input.hostId,
        instanceId: input.instanceId,
        generation: input.generation,
        threadId: input.threadId,
      };

      const poll = async () => {
        if (currentState().kind === "disposed") return;
        state = { kind: "polling" };

        try {
          const result = await listTabs(scope);
          const serialized = JSON.stringify(result);

          if (currentState().kind !== "disposed" && serialized !== previous) {
            previous = serialized;
            input.onChange(result);
          }
        } catch (error) {
          if (currentState().kind !== "disposed")
            input.onError(
              error instanceof Error ? error : new Error(String(error)),
            );
        } finally {
          if (currentState().kind !== "disposed") {
            const timer = setTimeout(() => {
              void poll();
            }, 2000);

            state = { kind: "scheduled", timer };
          }
        }
      };

      void poll();

      return {
        dispose() {
          if (state.kind === "scheduled") {
            clearTimeout(state.timer);
          }

          state = { kind: "disposed" };
        },
      };
    },
  };
}
