import { CronExpressionParser } from "cron-parser";

const CRON_FIELD_COUNT = 5;

class ScheduleValidationError extends Error {}

function parseExpression(args: {
  cron: string;
  now: number;
  timezone: string;
}) {
  try {
    return CronExpressionParser.parse(args.cron, {
      currentDate: new Date(args.now),
      tz: args.timezone,
    });
  } catch (error) {
    throw new ScheduleValidationError(
      error instanceof Error ? error.message : "Invalid cron expression",
    );
  }
}

function assertValidTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(
      new Date(0),
    );
  } catch {
    throw new ScheduleValidationError("Invalid timezone");
  }
}

export function validateScheduleDefinition(args: {
  cron: string;
  timezone: string;
}): void {
  const fields = args.cron.trim().split(/\s+/u);

  if (fields.length !== CRON_FIELD_COUNT) {
    throw new ScheduleValidationError(
      "Cron expression must have exactly 5 fields (minute hour day-of-month month day-of-week)",
    );
  }

  assertValidTimezone(args.timezone);
  parseExpression({
    cron: args.cron,
    now: Date.now(),
    timezone: args.timezone,
  });
}

export function computeNextScheduledTime(args: {
  cron: string;
  now: number;
  timezone: string;
}): number {
  validateScheduleDefinition({ cron: args.cron, timezone: args.timezone });

  return parseExpression(args).next().getTime();
}

export function validateOnceDefinition(args: {
  runAt: number;
  now: number;
}): void {
  if (args.runAt <= args.now) {
    throw new ScheduleValidationError(
      "One-shot run time must be in the future",
    );
  }
}

export function computeInitialNextRunAt(args: {
  trigger:
    | { triggerType: "schedule"; cron: string; timezone: string }
    | { triggerType: "once"; runAt: number };
  enabled: boolean;
  now: number;
}): number | null {
  if (!args.enabled) return null;

  if (args.trigger.triggerType === "once") {
    validateOnceDefinition({ runAt: args.trigger.runAt, now: args.now });

    return args.trigger.runAt;
  }

  return computeNextScheduledTime({
    cron: args.trigger.cron,
    timezone: args.trigger.timezone,
    now: args.now,
  });
}

type BotCalendar = { cron: string; timezone: string };

const dayMs = 86_400_000;

function localClock(timezone: string) {
  assertValidTimezone(timezone);

  if (/^[+-]/.test(timezone))
    throw new ScheduleValidationError("Select an IANA time zone.");

  const clock = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const wall = (instant: number) =>
    Date.parse(clock.format(instant).replace(" ", "T") + "Z");

  function resolve(local: number) {
    const candidates = new Set<number>();

    for (const sample of [local - dayMs, local, local + dayMs]) {
      const t = local - (wall(sample) - sample);

      if (wall(t) === local) candidates.add(t);
    }

    return candidates.size ? Math.min(...candidates) : null;
  }

  return { wall, resolve };
}

export function resolveBotWallTime(local: string, timezone: string): number {
  const ms = Date.parse(local + ":00Z");

  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 16) !== local)
    throw new ScheduleValidationError("Enter a valid local date and time.");
  const t = localClock(timezone).resolve(ms);

  if (t === null)
    throw new ScheduleValidationError(
      "That local time does not exist. Choose another time.",
    );

  return t;
}

export function describeBotTime(at: number, timezone: string) {
  const wall = localClock(timezone).wall(at);
  const minutes = Math.round((wall - at) / 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");

  const offset =
    (minutes < 0 ? "-" : "+") +
    pad(Math.floor(Math.abs(minutes) / 60)) +
    ":" +
    pad(Math.abs(minutes) % 60);

  return {
    at,
    local: new Date(wall).toISOString().slice(0, 16),
    timezone,
    offset,
  };
}

export function nextBotTimes(calendar: BotCalendar, after: number, count = 3) {
  validateScheduleDefinition(calendar);

  if (/H/i.test(calendar.cron.replace(/THU/gi, "")))
    throw new ScheduleValidationError(
      "Choose fixed times for reviewed schedules.",
    );
  const { wall, resolve } = localClock(calendar.timezone);

  const ticks = parseExpression({
    cron: calendar.cron,
    timezone: "UTC",
    now: wall(after),
  });

  const values: number[] = [];

  for (let n = 0; values.length < count && n < count + 2880; n++) {
    const at = resolve(ticks.next().getTime());

    if (at !== null && at > after) values.push(at);
  }

  if (values.length !== count)
    throw new ScheduleValidationError(
      "No matching local dates. Check the schedule.",
    );

  return values;
}
