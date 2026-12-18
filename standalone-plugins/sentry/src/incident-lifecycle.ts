import { incidentSchema, type Incident } from "../contract";

export const incidentRevisionSchema = incidentSchema
  .pick({ lastSeen: true, substatus: true })
  .strip();

export function isRenewedIncident(
  incident: Incident,
  previous: Pick<Incident, "lastSeen" | "substatus"> | null,
  finishedAt: string,
  outcome: "completed" | "skipped" = "completed",
): boolean {
  if (incident.status !== "unresolved") return false;

  const lastSeen = Date.parse(incident.lastSeen);
  const boundary = Date.parse(finishedAt);
  const regression = incident.substatus === "regressed" && previous?.substatus !== "regressed";

  // A skip produced no fix. Another occurrence alone cannot invalidate that decision.
  if (!previous)
    return outcome === "skipped"
      ? regression && lastSeen > boundary
      : regression || lastSeen > boundary;

  const priorSeen = Date.parse(previous.lastSeen);

  if (regression && lastSeen >= priorSeen) return true;

  return outcome === "completed" && lastSeen > Math.max(boundary, priorSeen);
}
