import { tasksRpcContract } from "../shared/contract";
import { delegationRpcContract } from "../delegate/contract";
import type { AccessRule } from ".";

export const TASKS_RPC_ACCESS = {
  createFolder: "owner",
  renameFolder: "owner",
  moveFolder: "owner",
  deleteFolder: "owner",
  listFolders: "member",
  createProject: "owner",
  updateProject: "owner",
  renameProjectPrefix: "owner",
  deleteProject: "owner",
  listProjects: "member",
  createTask: "member",
  getTask: "member",
  getTaskByKey: "member",
  updateTask: "member",
  deleteTask: "member",
  listTasks: "member",
  boardMove: "member",
  moveTaskToProject: "member",
  createLabel: "member",
  updateLabel: "owner",
  deleteLabel: "owner",
  listLabels: "member",
  createMilestone: "owner",
  updateMilestone: "owner",
  reorderMilestone: "owner",
  deleteMilestone: "owner",
  listMilestones: "member",
  createComment: "member",
  listComments: "member",
  listAttachments: "member",
  deleteAttachment: "member",
  listTaskThreads: "member",
  listTaskPullRequests: "member",
  createPreset: "owner",
  updatePreset: "owner",
  deletePreset: "owner",
  listPresets: "owner",
  listMachines: "owner",
  searchThreads: "owner",
  listAppProjects: "owner",
  sidebarOpenTaskCount: "member",
  sidebarSummary: "member",
  workSession: "member",
  listWorkReviewAttention: "member",
  dismissNeedsYou: "member",
  restoreNeedsYou: "member",
  setWorkStatusSource: "member",
  linkPullRequest: "member",
  unlinkPullRequest: "member",
  refreshWorkEvidence: "member",
  approveWorkRepository: "owner",
  setDeploySource: "owner",
  checkDeploySource: "owner",
  listDeployEnvironments: "owner",
  listWorkItems: "member",
  workSummary: "member",
  getWorkItem: "member",
} as const satisfies { [Method in keyof typeof tasksRpcContract]: AccessRule };

export const DELEGATION_RPC_ACCESS = {
  delegate: "owner",
  taskThreadsAttach: "owner",
  taskThreadsDetach: "member",
} as const satisfies {
  [Method in keyof typeof delegationRpcContract]: AccessRule;
};

export const PUBLICATION_ACCESS = {
  workLinear: "interactive",
  workChoices: "interactive",
  workReview: "interactive",
  workAccept: "interactive",
  workResume: "interactive",
  workReceipt: "interactive",
} as const;

export const SERVER_RPC_ACCESS = { ping: "open" } as const;

export const BOT_EVIDENCE_ACCESS = { botEvidenceSlice: "interactive" } as const;

export const ALL_RPC_ACCESS = {
  ...BOT_EVIDENCE_ACCESS,
  ...TASKS_RPC_ACCESS,
  ...DELEGATION_RPC_ACCESS,
  ...SERVER_RPC_ACCESS,
  ...PUBLICATION_ACCESS,
} as const;

export const OWNER_ACTIONS: Readonly<Record<string, string>> = {
  createFolder: "manage folders",
  renameFolder: "manage folders",
  moveFolder: "manage folders",
  deleteFolder: "manage folders",
  createProject: "manage Work projects",
  updateProject: "manage Work projects",
  renameProjectPrefix: "manage Work projects",
  deleteProject: "manage Work projects",
  updateLabel: "manage labels",
  deleteLabel: "manage labels",
  createMilestone: "manage milestones",
  updateMilestone: "manage milestones",
  reorderMilestone: "manage milestones",
  deleteMilestone: "manage milestones",
  createPreset: "manage agent presets",
  updatePreset: "manage agent presets",
  deletePreset: "manage agent presets",
  listPresets: "manage agent presets",
  listMachines: "browse machines",
  searchThreads: "search chats",
  listAppProjects: "link Omnyo projects",
  delegate: "start agent chats from Work",
  taskThreadsAttach: "attach chats",
  approveWorkRepository: "let Work read a repository",
  setDeploySource: "connect a deploy source",
  checkDeploySource: "connect a deploy source",
  listDeployEnvironments: "connect a deploy source",
};

export const HTTP_ACCESS = {
  "POST /attachments/upload": "token",
  "GET /attachments/download": "member",
  "DELETE /attachments/delete": "member",
} as const;
