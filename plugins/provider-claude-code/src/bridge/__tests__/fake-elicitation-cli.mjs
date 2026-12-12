import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [, , resultPath, elicitationJson, cancelTriggerPath] = process.argv;

const parsedConfig = JSON.parse(elicitationJson);

const isSequence = Array.isArray(parsedConfig);

const pendingResponses = new Map();

const cancelWatch = setInterval(() => {
  if (!existsSync(cancelTriggerPath)) return;
  clearInterval(cancelWatch);
  send({ type: "control_cancel_request", request_id: "elicitation-1" });
}, 20);

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function requestElicitation(requestId, request) {
  return new Promise((resolve) => {
    pendingResponses.set(requestId, resolve);
    send({
      type: "control_request",
      request_id: requestId,
      request,
    });
  });
}

async function runElicitationSequence(steps) {
  const results = [];

  for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
    const step = steps[stepIndex];
    const requests = Array.isArray(step?.parallel) ? step.parallel : [step];

    const stepResults = await Promise.all(
      requests.map((request, itemIndex) =>
        requestElicitation(`elicitation-${stepIndex}-${itemIndex}`, request),
      ),
    );

    results.push(...stepResults);
  }

  writeFileSync(resultPath, JSON.stringify({ results }));
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);

  if (message.type === "control_request") {
    send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: { commands: [], models: [], mcp_servers: [] },
      },
    });

    if (message.request.subtype === "initialize") {
      if (isSequence) {
        void runElicitationSequence(parsedConfig);
      } else {
        send({
          type: "control_request",
          request_id: "elicitation-1",
          request: parsedConfig,
        });
      }
    }
  }

  if (message.type === "control_response") {
    const resolvePending = pendingResponses.get(message.response.request_id);

    if (resolvePending) {
      pendingResponses.delete(message.response.request_id);
      resolvePending(message.response);

      return;
    }

    if (message.response.request_id === "elicitation-1") {
      writeFileSync(resultPath, JSON.stringify(message.response));
    }
  }
});
