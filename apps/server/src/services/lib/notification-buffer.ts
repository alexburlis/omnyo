import type {
  EnvironmentChangeKind,
  HostChangeKind,
  ProjectChangeKind,
  SystemChangeKind,
  ThreadChangeKind,
  ThreadChangeMetadata,
} from "@omnyo/domain";
import type {
  DbNotifier,
  DbTransaction,
  NotificationAudience,
} from "@omnyo/db";

export interface BufferedTransaction {
  tx: DbTransaction;
  notifications: NotificationBuffer;
}

interface BufferedNotification {
  flush(notifier: DbNotifier): void;
}

export class NotificationBuffer implements DbNotifier {
  private readonly notifications: BufferedNotification[] = [];

  notifyThread(
    threadId: string,
    changes: ThreadChangeKind[],
    audience: NotificationAudience,
    metadata?: ThreadChangeMetadata,
  ): void {
    this.notifications.push({
      flush: (notifier) =>
        notifier.notifyThread(threadId, [...changes], audience, metadata),
    });
  }

  notifyProject(
    projectId: string,
    changes: ProjectChangeKind[],
    audience: NotificationAudience,
  ): void {
    this.notifications.push({
      flush: (notifier) =>
        notifier.notifyProject(projectId, [...changes], audience),
    });
  }

  notifyEnvironment(
    environmentId: string,
    changes: EnvironmentChangeKind[],
    audience: NotificationAudience,
  ): void {
    this.notifications.push({
      flush: (notifier) =>
        notifier.notifyEnvironment(environmentId, [...changes], audience),
    });
  }

  notifyHost(
    hostId: string,
    changes: HostChangeKind[],
    audience: NotificationAudience,
  ): void {
    this.notifications.push({
      flush: (notifier) => notifier.notifyHost(hostId, [...changes], audience),
    });
  }

  notifySystem(
    changes: SystemChangeKind[],
    audience: NotificationAudience,
  ): void {
    this.notifications.push({
      flush: (notifier) => notifier.notifySystem([...changes], audience),
    });
  }

  flushInto(notifier: DbNotifier): void {
    for (const notification of this.notifications) {
      notification.flush(notifier);
    }
  }
}
