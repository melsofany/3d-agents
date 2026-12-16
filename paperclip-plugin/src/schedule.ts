// The same schedule shape the bridge used: days sun..sat, from/to "HH:MM",
// plus an "always" switch. Times are in the company timezone below.

export const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Day = (typeof WEEK)[number];

export interface Schedule {
  days: Day[];
  from: string;
  to: string;
  always: boolean;
}

export const TIMEZONE = "Africa/Cairo";
export const DEFAULT_SCHEDULE: Schedule = { days: ["sun", "mon", "tue", "wed", "thu"], from: "09:00", to: "18:00", always: false };

const HHMM = /^([01][0-9]|2[0-4]):([0-5][0-9])$/;

export function normalizeSchedule(input: unknown): Schedule {
  const raw = (input || {}) as Partial<Schedule>;
  if (raw.always === true) {
    return { days: WEEK.slice(), from: "00:00", to: "24:00", always: true };
  }
  const days = Array.isArray(raw.days)
    ? WEEK.filter((day) => raw.days!.map((value) => String(value).toLowerCase().slice(0, 3)).includes(day))
    : DEFAULT_SCHEDULE.days;
  const from = HHMM.test(String(raw.from || "")) ? String(raw.from) : DEFAULT_SCHEDULE.from;
  const to = HHMM.test(String(raw.to || "")) ? String(raw.to) : DEFAULT_SCHEDULE.to;
  return { days: days.length ? days : DEFAULT_SCHEDULE.days, from, to, always: false };
}

function toMinutes(value: string, fallback: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return fallback;
  return Math.min(Number(match[1]) * 60 + Number(match[2]), 1440);
}

/** Is this schedule open right now, in Cairo time? */
export function isOnDuty(schedule: Schedule, now: Date = new Date()): boolean {
  if (schedule.always) return true;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(now);
  const weekday = (parts.find((part) => part.type === "weekday")?.value || "").toLowerCase().slice(0, 3) as Day;
  const hour = Number(parts.find((part) => part.type === "hour")?.value || "0");
  const minute = Number(parts.find((part) => part.type === "minute")?.value || "0");
  const clock = (hour % 24) * 60 + minute;
  const from = toMinutes(schedule.from, 0);
  const to = toMinutes(schedule.to, 1440);
  const overnight = to <= from;
  const inWindow = overnight ? clock >= from || clock < to : clock >= from && clock < to;
  return schedule.days.includes(weekday) && inWindow;
}
