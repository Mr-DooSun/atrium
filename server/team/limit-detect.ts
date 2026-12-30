// Tells a usage limit that renews by itself from every other failed turn, and reads when it renews.
// A wrong "yes" moves a session to another account or makes it wait for nothing, so whatever is not
// clearly a renewing limit of this account counts as an ordinary failure.

export interface LimitStop {
  /** ISO time, or null when the provider did not say or said it in a way that is not certain. */
  resetsAt: string | null;
}

/** Codes that only ever mean an account's usage limit. */
const LIMIT_CODES = new Set(["usagelimitexceeded", "usage_limit_exceeded", "usage_limit_reached"]);

const HAVE = String.raw`\byou['’]?ve (?:hit|reached) your `;
const OWNER = String.raw`(?:(?:org(?:anization)?['’]s|account['’]s|claude|codex) )?`;
/** What only a plan's usage limit is named after: its windows and Claude's models. */
const WINDOW = String.raw`(?:(?:5-hour|five-hour|session|weekly|opus|sonnet|haiku|fable)(?: \d+(?:\.\d+)?)? )`;
/** The sentence ends here. "Your limit of …" and "your limit for …" are about something else. */
const ENDS = String.raw`limit(?= for this week\b|\s*(?:$|[.,;!|·∙•–—-]|\(?resets?\b))`;

/** The wordings Claude and Codex use for a plan's usage limit. Much else has a "limit" (context, messages,
 * files, requests a minute), so one is only taken for a usage limit when its words say so. */
const LIMIT_TEXTS = [
  new RegExp(`${HAVE}${OWNER}${WINDOW}{0,3}${ENDS}`, "i"),
  // "usage limit for <model>" too.
  new RegExp(String.raw`${HAVE}${OWNER}(?:(?:daily|monthly) |${WINDOW}{0,2})usage limit\b`, "i"),
  // Not "memory usage limit reached".
  /(?:^|[.:!·|]\s*|\b(?:claude(?: ai| code)?|codex|your|5-hour|five-hour|session|daily|weekly|monthly) )usage limit (?:has been |was )?(?:reached|exceeded)\b/i,
  new RegExp(String.raw`(?:^|[.:!·|]\s*|\b(?:claude|your|opus|sonnet|haiku|fable) )(?:5-hour|five-hour|weekly) limit reached\b`, "i"),
  /\byou['’]?re out of extra usage\b/i,
];

/** Stops that also use a limit's code or words, but do not renew at a time or are over in seconds. */
const OTHER_STOPS = [
  /\bnot your usage limit\b/i,
  /\btemporarily limiting requests\b/i,
  /\b(?:per[ -]min(?:ute)?|per[ -]second|TPM|RPM)\b/i,
  /\bcontext[ _-](?:length|window)\b|\bmaximum context\b|\b(?:prompt|input) is too long\b|\btoo many (?:input )?tokens\b/i,
  // Offers to buy more credits come with real limits, so only a missing balance counts here.
  /\bcredit[ _]balance\b|\bout of (?:usage )?credits\b|\binsufficient[ _](?:quota|funds|credits)\b/i,
  /\bbilling\b|\bpayment[ _]required\b|\bspend(?:ing)?[ _](?:cap|limit)\b|\bbudget\b/i,
];
const OTHER_CODES = /insufficient_quota|credit_balance|billing|payment_required|context_length/i;

/** A provider's notice is short. A long text that mentions a limit is something else. */
const MAX_NOTICE = 2_000;

export function readLimitStop(error: { code?: string; message: string }, observedAt: Date): LimitStop | null {
  const text = error.message.trim();
  if (text.length > MAX_NOTICE || OTHER_CODES.test(error.code ?? "") || OTHER_STOPS.some(pattern => pattern.test(text))) return null;
  if (!LIMIT_CODES.has(error.code?.toLowerCase() ?? "") && !LIMIT_TEXTS.some(pattern => pattern.test(text))) return null;
  return { resetsAt: readResetTime(text, observedAt)?.toISOString() ?? null };
}

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** A time this shortly past is the reset that just happened, not tomorrow's. */
const JUST_PAST = 10 * MINUTE;
const MAX_AHEAD = 40 * DAY;

const CUE = /\b(?:resets?|renews?|try again|available again)\b(?:\s*:)?\s+/gi;
const ISO = /^(?:at |on |after )?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i;
const UNITS: Record<string, number> = { s: 1000, m: MINUTE, h: HOUR, d: DAY };
const DURATION = /^(?:in |after )((?:(?:,|\band\b)?\s*\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|[smhd])\b\s*)+)/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const CLOCK = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b(?:\s*\(([^)]{1,60})\))?`;
const DATED = new RegExp(String.raw`^(?:at |on |after )?(${MONTHS.join("|")})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?(?:,| at|, at)? ${CLOCK}`, "i");
const TIME = new RegExp(String.raw`^(?:at |after )?${CLOCK}(?!\s*(?:on\b|,?\s*(?:mon|tue|wed|thu|fri|sat|sun)))`, "i");

/** Null when nothing is stated, when two stated times differ, or when a time makes no sense. */
export function readResetTime(text: string, observedAt: Date): Date | null {
  const found: Date[] = [];
  const epoch = /\blimit reached\|(\d{10}|\d{13})\b/i.exec(text)?.[1];
  if (epoch) found.push(new Date(Number(epoch) * (epoch.length === 10 ? 1000 : 1)));
  for (const cue of text.matchAll(CUE)) {
    const time = statedTime(text.slice(cue.index + cue[0].length), observedAt);
    if (time) found.push(time);
  }
  const [first] = found;
  if (!first || found.some(time => Math.abs(time.getTime() - first.getTime()) > MINUTE)) return null;
  const ahead = first.getTime() - observedAt.getTime();
  return ahead >= -JUST_PAST && ahead <= MAX_AHEAD ? first : null;
}

function statedTime(text: string, now: Date): Date | null {
  const iso = ISO.exec(text);
  if (iso) return valid(new Date(iso[1]!));
  const duration = DURATION.exec(text);
  if (duration) {
    let ms = 0;
    for (const [, amount, unit] of duration[1]!.matchAll(/(\d+(?:\.\d+)?)\s*([a-z])/gi)) ms += Number(amount) * UNITS[unit!.toLowerCase()]!;
    return new Date(now.getTime() + ms);
  }
  const dated = DATED.exec(text);
  if (dated) {
    const [, month, day, year, hour, minute, half, zone] = dated;
    const at = (y: number) => zoned({ year: y, month: MONTHS.indexOf(month!.toLowerCase()) + 1, day: Number(day) }, hour!, minute, half, zone);
    if (year) return at(Number(year));
    // Around New Year the time can belong to the year before or after.
    const thisYear = now.getUTCFullYear();
    return firstSince(now.getTime() - DAY, [thisYear - 1, thisYear, thisYear + 1].map(at));
  }
  const clock = TIME.exec(text);
  if (!clock) return null;
  const [, hour, minute, half, zone] = clock;
  let today: Parts;
  try { today = partsIn(now, zone); } catch { return null; }
  const at = (days: number) => {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + days));
    return zoned({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }, hour!, minute, half, zone);
  };
  // Shortly after midnight, a time late in the evening is yesterday's: it has just renewed.
  return firstSince(now.getTime() - JUST_PAST, [-1, 0, 1].map(at));
}

const firstSince = (earliest: number, times: (Date | null)[]) => times.find(time => time && time.getTime() >= earliest) ?? null;
const valid = (date: Date) => Number.isFinite(date.getTime()) ? date : null;
type Parts = { year: number; month: number; day: number; hour: number; minute: number };

/** Without a zone the provider meant this computer's. Throws for a zone nobody knows. */
function partsIn(date: Date, zone: string | undefined): Parts {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(date);
  const part = (type: string) => Number(parts.find(entry => entry.type === type)!.value);
  return { year: part("year"), month: part("month"), day: part("day"), hour: part("hour"), minute: part("minute") };
}

function zoned(date: Pick<Parts, "year" | "month" | "day">, hour: string, minute: string | undefined, half: string | undefined, zone: string | undefined): Date | null {
  let h = Number(hour);
  const m = Number(minute ?? 0);
  if (half) {
    if (h < 1 || h > 12) return null;
    h = h % 12 + (half.toLowerCase() === "pm" ? 12 : 0);
  } else if (minute === undefined) return null;
  if (h > 23 || m > 59) return null;
  const wanted = Date.UTC(date.year, date.month - 1, date.day, h, m);
  // "31 February" would silently become another day.
  if (new Date(wanted).getUTCDate() !== date.day) return null;
  try {
    // The zone's offset at the first guess can differ from the one at the result (daylight saving).
    let time = wanted;
    for (let pass = 0; pass < 2; pass++) {
      const seen = partsIn(new Date(time), zone);
      time += wanted - Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
    }
    return new Date(time);
  } catch { return null; }
}

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** When the account's used-up windows renew, from Paseo's usage reports; the last one counts, since
 * all of them must have room. Null unless one report is certainly this profile's. */
export function resetFromUsage(reports: unknown, profile: { id: string; label: string }, now: Date): string | null {
  if (!Array.isArray(reports)) return null;
  const mine = reports.map(asObject).filter(report => report &&
    (report.sourceId === profile.id || (/-profiles$/.test(String(report.sourceId)) && asObject(report.account)?.label === profile.label)));
  const windows = mine.length === 1 ? asObject(mine[0]!.report)?.windows : null;
  if (!Array.isArray(windows)) return null;
  const times = windows.map(asObject).flatMap(window => {
    // A window of one model says nothing about the account.
    if (!window || !["five_hour", "weekly", "session", "daily"].includes(String(window.id)) || typeof window.remainingPct !== "number" || window.remainingPct > 0) return [];
    const at = Date.parse(String(window.resetsAt));
    return at > now.getTime() && at - now.getTime() <= MAX_AHEAD ? [at] : [];
  });
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}
