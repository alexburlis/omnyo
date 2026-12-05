import canvasDashboard1440 from "./shots/canvas-dashboard-1440.webp";
import canvasDashboard2880 from "./shots/canvas-dashboard-2880.webp";
import chatImport1440 from "./shots/chat-import-1440.webp";
import chatImport2880 from "./shots/chat-import-2880.webp";
import chatToolCallExpanded1440 from "./shots/chat-tool-call-expanded-1440.webp";
import chatToolCallExpanded2880 from "./shots/chat-tool-call-expanded-2880.webp";
import chatToolCalls1440 from "./shots/chat-tool-calls-1440.webp";
import chatToolCalls2880 from "./shots/chat-tool-calls-2880.webp";
import inboxWhoNeedsYou1440 from "./shots/inbox-who-needs-you-1440.webp";
import inboxWhoNeedsYou2880 from "./shots/inbox-who-needs-you-2880.webp";
import stateMachine1440 from "./shots/state-machine-1440.webp";
import stateMachine2880 from "./shots/state-machine-2880.webp";
import storageCleanup1440 from "./shots/storage-cleanup-1440.webp";
import storageCleanup2880 from "./shots/storage-cleanup-2880.webp";
import taskBoard1440 from "./shots/task-board-1440.webp";
import taskBoard2880 from "./shots/task-board-2880.webp";
import teamChatChannel1440 from "./shots/team-chat-channel-1440.webp";
import teamChatChannel2880 from "./shots/team-chat-channel-2880.webp";

const shot = (small: string, large: string) => ({
  src: large,
  srcSet: `${small} 1440w, ${large} 2880w`,
});

export const SHOTS = {
  "canvas-dashboard": shot(canvasDashboard1440, canvasDashboard2880),
  "chat-import": shot(chatImport1440, chatImport2880),
  "chat-tool-call-expanded": shot(
    chatToolCallExpanded1440,
    chatToolCallExpanded2880,
  ),
  "chat-tool-calls": shot(chatToolCalls1440, chatToolCalls2880),
  "inbox-who-needs-you": shot(inboxWhoNeedsYou1440, inboxWhoNeedsYou2880),
  "state-machine": shot(stateMachine1440, stateMachine2880),
  "storage-cleanup": shot(storageCleanup1440, storageCleanup2880),
  "task-board": shot(taskBoard1440, taskBoard2880),
  "team-chat-channel": shot(teamChatChannel1440, teamChatChannel2880),
} as const;

export type ShotName = keyof typeof SHOTS;
