// How far a series moves, and what has to move with it. Apart from series.ts
// because the writers there all need the same two answers: the distance between
// two dates on the clock the series is written in, and the rule that describes
// the series once it is there.

import ICAL from 'ical.js'
import { localCompact } from '@/utils/timezone'
import { floatingTime, localDateStamp } from './vevent'

const DAY_MS = 86_400_000
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

/** Shift a date or date-time by `ms`, keeping its zone and DATE-ness. */
export function shiftTime(t: ICAL.Time, ms: number): ICAL.Time {
  const c = t.clone()
  if (t.isDate) {
    c.adjust(Math.round(ms / DAY_MS), 0, 0, 0)
  } else {
    c.adjust(0, 0, 0, Math.round(ms / 1000))
  }
  return c
}

/** `at` read on the clock `start` is written in: its zone, or its dates. */
function onClockOf(start: ICAL.Time, at: Date): ICAL.Time {
  if (start.isDate) return ICAL.Time.fromDateString(localDateStamp(at))
  // A zone the object does not define is read as the device's, which is also
  // what toJSDate does with it.
  if (!start.zone || start.zone === ICAL.Timezone.localTimezone) {
    return ICAL.Time.fromJSDate(at, false)
  }
  return ICAL.Time.fromJSDate(at, true).convertToZone(start.zone)
}

const wallMs = (t: ICAL.Time) => Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second)

/**
 * The slot of a series at `at`, in the kind and zone its DTSTART is written in.
 * The zone is the one the object defines, which also covers names Intl does not
 * know, such as the "W. Europe Standard Time" Outlook writes.
 */
export function slotAt(startProp: ICAL.Property | null, at: Date): ICAL.Time {
  const start = startProp?.getFirstValue() as ICAL.Time | undefined
  if (start?.isDate) return onClockOf(start, at)
  const tzid = startProp?.getParameter('tzid')
  if (!start || typeof tzid !== 'string' || !tzid) return ICAL.Time.fromJSDate(at, true)
  return start.zone?.tzid === tzid
    ? onClockOf(start, at)
    : floatingTime(localCompact(tzid, at.getTime()))
}

/**
 * From one instant to another in wall-clock time, as the series sees it. In
 * elapsed time, 27 March 10:00 to 30 March 10:00 is 71 hours, and a series moved
 * by 71 hours starts at 09:00.
 */
export function wallDelta(start: ICAL.Time, from: Date, to: Date): number {
  return wallMs(onClockOf(start, to)) - wallMs(onClockOf(start, from))
}

/**
 * Shift a time that belongs to the series `start` heads. One written in UTC next
 * to a zoned series is moved on the clock of the series, or it would be an hour
 * off on the other side of a clock change.
 */
export function shiftWithSeries(t: ICAL.Time, ms: number, start: ICAL.Time): ICAL.Time {
  const utc = ICAL.Timezone.utcTimezone
  if (t.isDate || start.isDate || t.zone !== utc || start.zone === utc) return shiftTime(t, ms)
  const moved = shiftTime(onClockOf(start, t.toJSDate()), ms)
  return ICAL.Time.fromJSDate(moved.toJSDate(), true)
}

/** Calendar days between two starts, each on its own clock. */
function daysBetween(from: ICAL.Time, to: ICAL.Time): number {
  const day = (t: ICAL.Time) => Date.UTC(t.year, t.month - 1, t.day)
  return Math.round((day(to) - day(from)) / DAY_MS)
}

const weekdayOf = (t: ICAL.Time) => WEEKDAYS[t.dayOfWeek() - 1]
const byDay = (rule: ICAL.Recur) => (rule.getComponent('BYDAY') as string[]).map(String)
const sameDays = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join()

/**
 * Whether two rules repeat on the same days. A weekly rule with no BYDAY repeats
 * on the weekday of its start, and the dialog always spells that day out.
 */
function sameWeekdays(rule: ICAL.Recur, stored: ICAL.Recur, from: ICAL.Time, to: ICAL.Time) {
  const days = byDay(rule)
  const before = byDay(stored)
  if (sameDays(days, before)) return true
  return !before.length && (sameDays(days, [weekdayOf(from)]) || sameDays(days, [weekdayOf(to)]))
}

/**
 * Whether `rule` is the stored one with at most its end written differently, so
 * a COUNT in it still counts from the old start.
 */
export function samePattern(
  rule: ICAL.Recur,
  stored: ICAL.Recur,
  from: ICAL.Time,
  to: ICAL.Time
): boolean {
  const rest = (r: ICAL.Recur) => {
    const copy = r.clone()
    copy.setComponent('BYDAY', [])
    copy.until = null
    return copy.toString()
  }
  return sameWeekdays(rule, stored, from, to) && rest(rule) === rest(stored)
}

// The weekdays of a weekly rule move with its start: a Monday series moved to
// Tuesday otherwise keeps repeating on Mondays, and its exclusions stop
// matching. Monthly and yearly rules are left as they are, because "the 2nd
// Tuesday" a day later can mean more than one thing.
function shiftWeekdays(rule: ICAL.Recur, days: number): void {
  const before = byDay(rule)
  const by = ((days % 7) + 7) % 7
  if (rule.freq !== 'WEEKLY' || !before.length || !by) return
  const move = (day: string) => WEEKDAYS[(WEEKDAYS.indexOf(day) + by) % 7]
  rule.setComponent('BYDAY', before.map(move))
  // With an INTERVAL it matters which days share a week. When only some of them
  // cross into the next one, the week has to start later as well.
  const crossed = before.map((d) => ((WEEKDAYS.indexOf(d) + 8 - rule.wkst) % 7) + by >= 7)
  if (rule.interval > 1 && crossed.includes(true) && crossed.includes(false)) {
    rule.wkst = (((rule.wkst - 1 + by) % 7) + 1) as typeof rule.wkst
  }
}

const sameLocalDay = (a: ICAL.Time, b: ICAL.Time) =>
  localDateStamp(a.toJSDate()) === localDateStamp(b.toJSDate())

function isEndOfDay(t: ICAL.Time): boolean {
  const at = t.toJSDate()
  return at.getHours() === 23 && at.getMinutes() === 59 && at.getSeconds() === 59
}

/**
 * Move `rule` with its series, from a start at `from` to one at `to`. Only what
 * still says the same as the `stored` rule moves: days or an end the user has
 * just picked are already where they want them.
 */
export function moveRule(
  rule: ICAL.Recur,
  stored: ICAL.Recur,
  from: ICAL.Time,
  to: ICAL.Time
): void {
  const days = daysBetween(from, to)
  if (sameDays(byDay(rule), byDay(stored))) shiftWeekdays(rule, days)

  if (!rule.until || !stored.until || !sameLocalDay(rule.until, stored.until)) return
  // The dialog only knows the date and sends the end of that day. The stored
  // instant can be earlier, as it is in a series that was split, and replacing
  // it would bring back the event the split removed.
  const until = rule.until.isDate === stored.until.isDate ? stored.until : rule.until
  if (until.isDate || isEndOfDay(until)) {
    rule.until = shiftWithSeries(until, days * DAY_MS, from)
  } else {
    rule.until =
      from.isDate === to.isDate ? shiftWithSeries(until, wallMs(to) - wallMs(from), from) : until
  }
}
