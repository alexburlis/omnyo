export const connectorOperations = {
  "github.events.receive": {
    pluginId: "workspace-github",
    minimum: "0.2.3",
    label: "Receive GitHub events",
  },
  "slack.events.receive": {
    pluginId: "omnyo--slack-bot",
    minimum: "0.1.0",
    label: "Receive Slack events",
  },
  "slack.replies.send": {
    pluginId: "omnyo--slack-bot",
    minimum: "0.1.0",
    label: "Send reviewed Slack replies",
  },
  "linear.events.receive": {
    pluginId: "omnyo--linear-bot",
    minimum: "0.1.0",
    label: "Receive Linear events",
  },
  "webhook.events.receive": {
    pluginId: "automations",
    minimum: "0.1.0",
    label: "Receive signed webhooks",
  },
};

export function connectorOperation(op: string) {
  return Object.hasOwn(connectorOperations, op)
    ? connectorOperations[op as keyof typeof connectorOperations]
    : null;
}
