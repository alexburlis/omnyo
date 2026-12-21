import type { Hono } from "hono";
import type { ApiSchemaFromRouteDescriptors } from "@omnyo/host-daemon-contract/hono-typed-routes";
import {
  environmentsRoutes,
  previewsRoutes,
  terminalsRoutes,
} from "./routes/environments.js";
import {
  desktopBrowsersRoutes,
  hostsRoutes,
  machineAccessRoutes,
  serverRoutes,
} from "./routes/hosts.js";
import { inboxRoutes, queueRoutes } from "./routes/inbox.js";
import {
  filePreviewsRoutes,
  filesRoutes,
  projectsRoutes,
  promptHistoryRoutes,
} from "./routes/projects.js";
import { systemRoutes } from "./routes/system.js";
import { sharingRoutes } from "./routes/sharing.js";
import { teamRoutes } from "./routes/team.js";
import {
  attentionRoutes,
  threadGroupsRoutes,
  threadSectionsRoutes,
  threadsRoutes,
} from "./routes/threads.js";

export const publicApiRoutes = {
  attention: attentionRoutes,
  machineAccess: machineAccessRoutes,
  promptHistory: promptHistoryRoutes,
  projects: projectsRoutes,
  files: filesRoutes,
  filePreviews: filePreviewsRoutes,
  desktopBrowsers: desktopBrowsersRoutes,
  hosts: hostsRoutes,
  server: serverRoutes,
  previews: previewsRoutes,
  terminals: terminalsRoutes,
  environments: environmentsRoutes,
  threadSections: threadSectionsRoutes,
  threadGroups: threadGroupsRoutes,
  threads: threadsRoutes,
  inbox: inboxRoutes,
  queue: queueRoutes,
  system: systemRoutes,
  team: teamRoutes,
  sharing: sharingRoutes,
};

export type PublicApiSchema = ApiSchemaFromRouteDescriptors<
  typeof publicApiRoutes
>;

export type PublicApiRoutes = Hono<{}, PublicApiSchema, "/">;
