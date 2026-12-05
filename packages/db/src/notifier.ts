import type {
  ThreadChangeKind,
  ThreadChangeMetadata,
  ProjectChangeKind,
  EnvironmentChangeKind,
  HostChangeKind,
  SystemChangeKind,
} from "@omnyo/domain";

export type NotificationAudience =
  | { kind: "owner" }
  | { kind: "user"; userId: string }
  | { kind: "users"; userIds: readonly string[] }
  | {
      kind: "resource";
      resourceKind: "project" | "thread" | "environment" | "host";
      resourceId: string;
    }
  | { kind: "all" };

export interface DbNotifier {
  notifyThread(
    threadId: string,
    changes: ThreadChangeKind[],
    audience: NotificationAudience,
    metadata?: ThreadChangeMetadata,
  ): void;
  notifyProject(
    projectId: string,
    changes: ProjectChangeKind[],
    audience: NotificationAudience,
  ): void;
  notifyEnvironment(
    environmentId: string,
    changes: EnvironmentChangeKind[],
    audience: NotificationAudience,
  ): void;
  notifyHost(
    hostId: string,
    changes: HostChangeKind[],
    audience: NotificationAudience,
  ): void;
  notifySystem(
    changes: SystemChangeKind[],
    audience: NotificationAudience,
  ): void;
}

export const noopNotifier: DbNotifier = {
  notifyThread() {},
  notifyProject() {},
  notifyEnvironment() {},
  notifyHost() {},
  notifySystem() {},
};
