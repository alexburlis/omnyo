import type { TimelineTurnActivity } from "@omnyo/server-contract";
import { assertNever } from "@omnyo/domain/core-ui";
import { isBenignNonZeroCommandExit } from "./command-phase.js";
import type { EventProjectionMessage } from "./event-projection-types.js";
import {
  analyzeWorkFailureRecovery,
  type WorkFailureStep,
} from "./work-failure-recovery.js";
import { relativizeWorkspacePath } from "./workspace-path.js";

function toWorkFailureStep(
  message: EventProjectionMessage,
): WorkFailureStep | null {
  switch (message.kind) {
    case "error":
      return {
        category: "error",
        failed: true,
        interrupted: false,
        succeeded: false,
      };
    case "command": {
      const benign =
        message.status !== "interrupted" &&
        message.approvalStatus !== "denied" &&
        isBenignNonZeroCommandExit(
          message.command,
          message.exitCode,
          message.output,
        );

      const failed = !benign && message.status === "error";

      return {
        category: "command",
        failed,
        interrupted: message.status === "interrupted",
        succeeded: !failed && (message.status === "completed" || benign),
        command: message.command,
      };
    }

    case "file-read":
    case "search":
    case "image-view":
    case "web-search":
    case "web-fetch":
      return {
        category: "exploration",
        failed: message.status === "error",
        interrupted: message.status === "interrupted",
        succeeded: message.status === "completed",
      };
    case "file-edit":
      return {
        category: "file-change",
        failed: message.status === "error",
        interrupted: message.status === "interrupted",
        succeeded: message.status === "completed",
      };
    case "tool-call":
    case "extension":
    case "delegation":
    case "workflow":
    case "image-generation":
      return {
        category: "tool",
        failed: message.status === "error",
        interrupted: message.status === "interrupted",
        succeeded: message.status === "completed",
        toolName: "toolName" in message ? message.toolName : undefined,
      };
    case "user":
    case "assistant-text":
    case "plan-steps":
    case "operation":
    case "permission-grant-lifecycle":
    case "user-question-lifecycle":
    case "plugin-form-lifecycle":
      return null;
    default:
      return assertNever(message);
  }
}

export function summarizeTurnActivity(
  messages: readonly EventProjectionMessage[],
  workspaceRoot: string | null,
): TimelineTurnActivity {
  const files = new Set<string>();
  const failureSteps: WorkFailureStep[] = [];

  const addFile = (path: string) => {
    files.add(
      relativizeWorkspacePath(path, workspaceRoot).replace(/^\.\//u, ""),
    );
  };

  const activity: TimelineTurnActivity = {
    commands: 0,
    files: 0,
    searches: 0,
    tools: 0,
    warnings: 0,
    failures: 0,
  };

  for (const message of messages) {
    const failureStep = toWorkFailureStep(message);

    if (failureStep !== null) failureSteps.push(failureStep);

    switch (message.kind) {
      case "command": {
        const exploration = message.parsedIntents.filter(
          (intent) => intent.type === "read" || intent.type === "search",
        );

        if (exploration.length === 0) activity.commands += 1;

        for (const intent of exploration) {
          if (intent.type === "read") {
            addFile(intent.path ?? intent.name);
          } else {
            activity.searches += 1;
          }
        }

        break;
      }

      case "file-read":
        addFile(message.path);
        break;
      case "file-edit":
        for (const change of message.changes) addFile(change.path);

        break;
      case "search":
      case "web-fetch":
        activity.searches += 1;
        break;
      case "web-search":
        activity.searches += Math.max(1, message.queries.length);
        break;
      case "tool-call":
      case "extension":
      case "delegation":
      case "workflow":
      case "image-generation":
      case "image-view":
        activity.tools += 1;
        break;
      case "operation":
        if (message.opType === "warning" || message.opType === "deprecation") {
          activity.warnings += 1;
        }

        break;
      case "user":
      case "assistant-text":
      case "plan-steps":
      case "permission-grant-lifecycle":
      case "user-question-lifecycle":
      case "plugin-form-lifecycle":
      case "error":
        break;
      default:
        assertNever(message);
    }
  }

  activity.files = files.size;
  activity.failures = analyzeWorkFailureRecovery(failureSteps).unrecoveredCount;

  return activity;
}
