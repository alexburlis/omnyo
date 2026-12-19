import type { RecordTelemetryEventRequest } from "@omnyo/server-contract";
import { readClientUsageConsent } from "@/lib/usage-consent";
import { sdk } from "@/lib/sdk";

export type OnboardingEntry = "first_run" | "replay";

export interface OnboardingTelemetryBuffer {
  started?: Extract<
    RecordTelemetryEventRequest,
    { name: "onboarding_started" }
  >;
  agentState?: Extract<
    RecordTelemetryEventRequest,
    { name: "onboarding_agent_state" }
  >;
  events: RecordTelemetryEventRequest[];
}

export function createOnboardingTelemetryBuffer(): OnboardingTelemetryBuffer {
  return { events: [] };
}

export function recordTelemetryEvent(event: RecordTelemetryEventRequest): void {
  void sdk.system
    .experimental_recordTelemetryEvent(event)
    .catch(() => undefined);
}

export function emitBufferedOnboardingEvent(
  buffer: OnboardingTelemetryBuffer,
  event: RecordTelemetryEventRequest,
): void {
  if (!readClientUsageConsent().active) {
    if (event.name === "onboarding_started") {
      buffer.started = event;
    } else if (event.name === "onboarding_agent_state") {
      buffer.agentState = event;
    } else {
      buffer.events.push(event);
    }

    return;
  }

  recordTelemetryEvent(event);
}

export function flushOnboardingTelemetryBuffer(
  buffer: OnboardingTelemetryBuffer,
): void {
  if (!readClientUsageConsent().active) {
    return;
  }

  if (buffer.started) {
    recordTelemetryEvent(buffer.started);
    buffer.started = undefined;
  }

  if (buffer.agentState) {
    recordTelemetryEvent(buffer.agentState);
    buffer.agentState = undefined;
  }

  const queued = buffer.events.splice(0);

  for (const event of queued) {
    recordTelemetryEvent(event);
  }
}

export function discardOnboardingTelemetryBuffer(
  buffer: OnboardingTelemetryBuffer,
): void {
  buffer.started = undefined;
  buffer.agentState = undefined;
  buffer.events.length = 0;
}
