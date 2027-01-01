import type { Question } from "@omnyo/shared-ui/question-form-state";

export const requestStates = {
  "request-loading": "Recovery · Loading",
  sending: "Recovery · Submitting",
  unsent: "Recovery · Could not send",
  refused: "Recovery · Refused",
  changed: "Recovery · Revised request",
  uncertain: "Recovery · Unknown receipt",
  answered: "Recovery · Answered elsewhere",
  interrupted: "Recovery · Interrupted",
  readonly: "Recovery · Read only",
};

export type RequestStage = keyof typeof requestStates;

export const decisionExamples = {
  file: "Inbox · File change",
  scope: "Inbox · Folder and network access",
  tool: "Inbox · Tool call",
  proposal: "Inbox · Watch proposal",
  manual: "Inbox · Waiting on you",
  returned: "Inbox · Result arrived",
  blocked: "Inbox · Blocked by another chat",
  failure: "Inbox · Retry unavailable",
  prose: "Inbox · Request for a reply",
  queued: "Inbox · Two pending requests",
  form: "Inbox · Plugin form",
  external: "Inbox · External step",
  unsupported: "Inbox · Plugin unavailable",
  report: "Inbox · Report event",
  "watch-event": "Inbox · Wait for event",
  shelve: "Inbox · Shelf proposal",
  "stop-waiting": "Inbox · Stop waiting",
  optional: "Inbox · Optional input",
  permission: "Inbox · Command approval",
  choices: "Inbox · Two questions",
  plan: "Inbox · Plan review",
  retry: "Inbox · Failed check",
};

export type RequestKind = Exclude<keyof typeof decisionExamples, "retry">;

export const settingsQuestions: Question[] = [
  {
    id: "layout",
    shortLabel: "Layout",
    prompt: "How should we organize settings?",
    multiSelect: false,
    allowFreeText: false,
    options: [
      {
        value: "sidebar",
        label: "Sidebar",
        description: "All nine sections stay visible.",
        recommended: true,
      },
      {
        value: "tabs",
        label: "Top tabs",
        description: "Group related sections into four tabs.",
      },
      {
        value: "page",
        label: "One page",
        description: "Scroll through sections with jump links.",
      },
    ],
  },
  {
    id: "shortcuts",
    shortLabel: "Quick access",
    prompt: "Which sections should get shortcuts?",
    multiSelect: true,
    allowFreeText: false,
    options: [
      { value: "models", label: "Models" },
      { value: "machines", label: "Machines" },
      { value: "keys", label: "Keyboard shortcuts" },
    ],
  },
];

export const checkCommand = "pnpm test -- src/export/captions.test.ts";

export const recoveryPlan = [
  {
    label: "Save the upload position",
    detail:
      "Keep the last confirmed chunk locally. Clear it when the upload finishes or the user cancels.",
  },
  {
    label: "Resume on Wi-Fi",
    detail:
      "Check the file fingerprint before sending more data. Ask before switching to cellular.",
  },
  {
    label: "Test interruptions",
    detail:
      "Drop the connection at 10%, 50% and 99%. Verify that the server receives exactly one complete file.",
  },
];
