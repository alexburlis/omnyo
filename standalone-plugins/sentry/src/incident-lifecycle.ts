import { incidentSchema, type Incident } from "../contract";

export const incidentRevisionSchema = incidentSchema
  .pick({ lastSeen: true, substatus: true })
  .strip();

export function isRenewedIncident(
  incident: Incident,
  previous: Pick<Incident, "lastSeen" | "substatus"> | null,
  finishedAt: string,
): boolean {
  if (incident.status !== "unresolved") return false;

  return (
    (incident.substatus === "regressed" &&
      previous?.substatus !== "regressed" &&
      (!previous || Date.parse(incident.lastSeen) >= Date.parse(previous.lastSeen))) ||
    Date.parse(incident.lastSeen) >
      Math.max(Date.parse(finishedAt), previous ? Date.parse(previous.lastSeen) : 0)
  );
}
