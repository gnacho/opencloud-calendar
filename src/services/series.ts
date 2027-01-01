// Surgery on a recurring series: patch it, exclude one occurrence, cut it
// short, override a single instance, or split it in two at a date. The hardest
// part of this service, and the one with the densest tests behind it.

import ICAL from 'ical.js'
import { localCompact, userTimeZone } from '@/utils/timezone'
import {
  editableEvent,
  ensureVTimeZone,
  floatingTime,
  localDateStamp,
  setDateProperty
} from './vevent'
import { moveRule, samePattern, shiftTime, shiftWithSeries, slotAt, wallDelta } from './seriesShift'

/** An independent copy of a VEVENT, to edit without touching the original. */
function copyOf(vevent: ICAL.Component): ICAL.Component {
  return ICAL.Component.fromString(vevent.toString())
}

/** Drop from a VEVENT what makes it repeat. */
function removeRecurrence(vevent: ICAL.Component): void {
  for (const name of ['rrule', 'exrule', 'rdate', 'exdate']) vevent.removeAllProperties(name)
}

/** Shift every date listed in the EXDATEs or RDATEs of a series. */
function shiftListed(vevent: ICAL.Component, name: string, ms: number, start: ICAL.Time): void {
  for (const prop of vevent.getAllProperties(name)) {
    // An RDATE may also hold periods, which this app does not draw.
    if (prop.type === 'period') continue
    prop.setValues(prop.getValues().map((v: ICAL.Time) => shiftWithSeries(v, ms, start)))
  }
}

/** Title, description and location: the fields this app owns on a VEVENT. */
function applyEditableFields(vevent: ICAL.Component, fields: SeriesFields): void {
  vevent.updatePropertyWithValue('summary', fields.title)
  vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))
  for (const [name, value] of [
    ['description', fields.description],
    ['location', fields.location]
  ] as const) {
    if (value) vevent.updatePropertyWithValue(name, value)
    else vevent.removeProperty(name)
  }
}

/** Write DTSTART/DTEND for an absolute start and end, zone and all-day aware. */
function applyAbsoluteTimes(
  comp: ICAL.Component,
  vevent: ICAL.Component,
  fields: SeriesFields
): void {
  const zone = fields.allDay ? '' : userTimeZone()
  const usesZone = zone !== '' && zone !== 'UTC'
  // The VEVENT is a copy of a stored one, which may have stated its length as a
  // DURATION. That and DTEND are mutually exclusive (RFC 5545 section 3.6.1).
  vevent.removeProperty('duration')
  if (fields.allDay) {
    setDateProperty(vevent, 'dtstart', ICAL.Time.fromDateString(localDateStamp(fields.start)))
    setDateProperty(vevent, 'dtend', ICAL.Time.fromDateString(localDateStamp(fields.end)))
  } else if (usesZone) {
    ensureVTimeZone(comp, zone)
    setDateProperty(
      vevent,
      'dtstart',
      floatingTime(localCompact(zone, fields.start.getTime())),
      zone
    )
    setDateProperty(vevent, 'dtend', floatingTime(localCompact(zone, fields.end.getTime())), zone)
  } else {
    setDateProperty(vevent, 'dtstart', ICAL.Time.fromJSDate(fields.start, true))
    setDateProperty(vevent, 'dtend', ICAL.Time.fromJSDate(fields.end, true))
  }
}

/** TZID parameter of a date property, when it has one. */
// Rejecting the empty string is a measured equivalent (#218): ical.js answers
// `''` for a `TZID=` with nothing after it, and every caller here reads the
// result as a boolean - including setDateProperty, which writes the parameter
// only `if (zone)`. Kept because an empty TZID is not a zone, and saying so here
// is cheaper than trusting four call sites to keep treating it as one.
function tzidOf(prop: ICAL.Property | null | undefined): string | null {
  const raw = prop?.getParameter('tzid')
  return typeof raw === 'string' && raw ? raw : null
}

/** Instances the rule yields strictly before `cutoff`, capped for safety. */
function countInstancesBefore(recur: ICAL.Recur, start: ICAL.Time, cutoff: Date): number {
  const it = recur.iterator(start)
  let used = 0
  for (let i = 0; i < 10000; i++) {
    const next = it.next()
    if (!next) break
    if (next.toJSDate().getTime() >= cutoff.getTime()) break
    used++
  }
  return used
}

export interface SeriesFields {
  title: string
  description?: string
  location?: string
  start: Date
  end: Date
  allDay: boolean
  rrule?: string
}

/**
 * Apply an edit made on one occurrence to its series.
 *
 * `originalStart` is the start of the occurrence as it was loaded. The series
 * master moves by the same offset the user moved the occurrence; its own
 * DTSTART is not replaced by the occurrence's. Writing the occurrence start
 * into the master (the previous behaviour) made the series begin at the
 * occurrence that was edited, so renaming the tenth meeting of a weekly
 * series erased the nine before it. EXDATEs and the RECURRENCE-IDs of
 * overrides move with the series so they keep pointing at their instances.
 *
 * Times keep their TZID: the previous code put a UTC value under the old
 * TZID parameter ("DTSTART;TZID=Europe/Madrid:20260302T090000Z"), which RFC
 * 5545 forbids and other parsers reject.
 */
export function patchSeriesIcs(
  existingIcs: string,
  seriesUid: string,
  fields: SeriesFields,
  originalStart?: Date
): string {
  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const vevent = editableEvent(comp, seriesUid)
  if (!vevent) throw new Error('No VEVENT found in calendar data')
  applyEditableFields(vevent, fields)

  const startProp = vevent.getFirstProperty('dtstart')
  const masterStart = startProp?.getFirstValue() as ICAL.Time | undefined
  if (startProp && masterStart) {
    const from = originalStart ?? masterStart.toJSDate()
    const delta = wallDelta(masterStart, from, fields.start)
    const duration = fields.end.getTime() - fields.start.getTime()
    const masterEnd = new ICAL.Event(vevent).endDate
    // The fallback is a measured equivalent (#218): with a DTSTART in hand -
    // which the guard above requires - ical.js always answers an end date. It
    // derives it from DTEND, from DURATION, or from DTSTART itself (plus a day
    // for an all-day event), so this half is unreachable. Kept as the harmless
    // way to say that a series with no end is a series nothing lengthened.
    const oldDuration = masterEnd
      ? masterEnd.toJSDate().getTime() - masterStart.toJSDate().getTime()
      : duration

    if (fields.allDay !== masterStart.isDate) {
      // Switching between all-day and timed: rewrite both dates, as a single
      // event edit does. EXDATEs of the old kind can no longer match, so they
      // go with it.
      const local = ICAL.Time.fromJSDate(masterStart.toJSDate(), false)
      const newStart = shiftTime(local, wallDelta(local, from, fields.start)).toJSDate()
      const newEnd = new Date(newStart.getTime() + duration)
      const zone = fields.allDay ? '' : userTimeZone()
      const usesZone = zone !== '' && zone !== 'UTC'
      vevent.removeProperty('duration')
      vevent.removeAllProperties('exdate')
      if (fields.allDay) {
        setDateProperty(vevent, 'dtstart', ICAL.Time.fromDateString(localDateStamp(newStart)))
        setDateProperty(vevent, 'dtend', ICAL.Time.fromDateString(localDateStamp(newEnd)))
      } else if (usesZone) {
        ensureVTimeZone(comp, zone)
        setDateProperty(
          vevent,
          'dtstart',
          floatingTime(localCompact(zone, newStart.getTime())),
          zone
        )
        setDateProperty(vevent, 'dtend', floatingTime(localCompact(zone, newEnd.getTime())), zone)
      } else {
        setDateProperty(vevent, 'dtstart', ICAL.Time.fromJSDate(newStart, true))
        setDateProperty(vevent, 'dtend', ICAL.Time.fromJSDate(newEnd, true))
      }
    } else if (delta !== 0 || duration !== oldDuration) {
      const newStart = shiftTime(masterStart, delta)
      startProp.setValue(newStart) // keeps TZID / VALUE=DATE
      const endProp = vevent.getFirstProperty('dtend')
      if (endProp) {
        endProp.setValue(shiftTime(newStart, duration))
      } else if (vevent.getFirstProperty('duration')) {
        vevent.updatePropertyWithValue(
          'duration',
          ICAL.Duration.fromSeconds(Math.round(duration / 1000))
        )
      } else {
        // Neither: an event whose end the server never stated, which is what a
        // generator writing all-day series tends to produce. Measured for #262:
        // moving and lengthening one wrote the new DTSTART and nothing else, so
        // the new length was dropped without a word and the next read put the
        // series back at the implied one day. State the end rather than leave
        // it implied, in the same kind the series is written in.
        setDateProperty(vevent, 'dtend', shiftTime(newStart, duration), tzidOf(startProp))
      }
      if (delta !== 0) {
        shiftListed(vevent, 'exdate', delta, masterStart)
        shiftListed(vevent, 'rdate', delta, masterStart)
        for (const override of comp.getAllSubcomponents('vevent')) {
          const rid = override.getFirstProperty('recurrence-id')
          if (
            rid &&
            override.getFirstPropertyValue('uid') === vevent.getFirstPropertyValue('uid')
          ) {
            rid.setValue(shiftWithSeries(rid.getFirstValue() as ICAL.Time, delta, masterStart))
          }
        }
      }
    }
  }

  const stored = vevent.getFirstPropertyValue('rrule') as ICAL.Recur | null
  if (fields.rrule === '') {
    // One event is left. Listed dates and edited occurrences would go on
    // showing as events of their own.
    removeRecurrence(vevent)
    const uid = vevent.getFirstPropertyValue('uid')
    for (const other of comp.getAllSubcomponents('vevent')) {
      if (other !== vevent && other.getFirstPropertyValue('uid') === uid) {
        comp.removeSubcomponent(other)
      }
    }
  } else if (fields.rrule || stored) {
    const rule = fields.rrule ? ICAL.Recur.fromString(fields.rrule) : stored!.clone()
    const newStart = vevent.getFirstPropertyValue('dtstart') as ICAL.Time | null
    if (stored && masterStart && newStart) moveRule(rule, stored, masterStart, newStart)
    vevent.updatePropertyWithValue('rrule', rule)
  }
  if (vevent.getFirstProperty('last-modified')) {
    vevent.updatePropertyWithValue('last-modified', ICAL.Time.fromJSDate(new Date(), true))
  }
  return comp.toString()
}

/**
 * Remove one occurrence from a series: an EXDATE on the master for the
 * occurrence's original start (its RECURRENCE-ID, not where it was moved to)
 * and, if the occurrence had been edited, its override VEVENT. Keying the
 * EXDATE on the moved start (the previous behaviour) left a moved occurrence
 * in place and wrote an EXDATE matching no instance.
 */
export function excludeOccurrenceIcs(
  existingIcs: string,
  seriesUid: string,
  recurrenceId: Date,
  allDay: boolean
): string {
  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const vevent = editableEvent(comp, seriesUid)
  if (!vevent) throw new Error('No VEVENT found in calendar data')
  const uid = vevent.getFirstPropertyValue('uid')

  for (const override of comp.getAllSubcomponents('vevent')) {
    const rid = override.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    if (!rid || override.getFirstPropertyValue('uid') !== uid) continue
    const same =
      rid.isDate || allDay
        ? localDateStamp(rid.toJSDate()) === localDateStamp(recurrenceId)
        : rid.toJSDate().getTime() === recurrenceId.getTime()
    if (same) comp.removeSubcomponent(override)
  }

  const exdate = allDay
    ? ICAL.Time.fromDateString(localDateStamp(recurrenceId))
    : ICAL.Time.fromJSDate(recurrenceId, true)
  vevent.addPropertyWithValue('exdate', exdate)
  return comp.toString()
}

/**
 * Truncate a series so it ends before `cutoff`, an occurrence's
 * RECURRENCE-ID (not where it was moved to).
 *
 * The rule gets an UNTIL just before the cut and its COUNT is dropped: the
 * resulting instance set is the same, and UNTIL is what says "stop here".
 * `UNTIL` is UTC for a date-time series and a DATE for an all-day one, as RFC
 * 5545 requires. Overrides, EXDATEs and RDATEs at or after the cut no longer
 * describe anything and go with it.
 *
 * Returns null when the cut is the first instance: nothing would remain, so
 * the caller deletes the whole object instead.
 */
export function truncateSeriesIcs(
  existingIcs: string,
  seriesUid: string,
  cutoff: Date
): string | null {
  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const vevent = editableEvent(comp, seriesUid)
  if (!vevent) throw new Error('No VEVENT found in calendar data')
  const masterStart = vevent.getFirstProperty('dtstart')?.getFirstValue() as ICAL.Time | undefined
  if (!masterStart || cutoff.getTime() <= masterStart.toJSDate().getTime()) return null
  // UNTIL must have the same kind as the series' DTSTART, whatever the event
  // being edited says: an all-day series is truncated with a DATE.
  const allDay = masterStart.isDate

  const before = (t: ICAL.Time) => t.toJSDate().getTime() < cutoff.getTime()

  const rrule = vevent.getFirstProperty('rrule')
  if (rrule) {
    const recur = rrule.getFirstValue() as ICAL.Recur
    recur.count = null
    recur.until = allDay
      ? shiftTime(ICAL.Time.fromDateString(localDateStamp(cutoff)), -86_400_000)
      : ICAL.Time.fromJSDate(new Date(cutoff.getTime() - 1000), true)
    vevent.updatePropertyWithValue('rrule', recur)
  }

  // EXDATEs are leaves of the rule; those at or after the cut vanished with it.
  // RDATEs after the cut would reintroduce instances the user just removed.
  for (const name of ['exdate', 'rdate'] as const) {
    const kept: { time: ICAL.Time; tzid: string | null }[] = []
    for (const prop of vevent.getAllProperties(name)) {
      const rawTzid = prop.getParameter('tzid')
      const tzid = typeof rawTzid === 'string' ? rawTzid : null
      for (const time of prop.getValues() as ICAL.Time[]) {
        if (before(time)) kept.push({ time, tzid })
      }
    }
    // ical.js has no per-property removal, and rebuilding the values with
    // addPropertyWithValue drops the TZID parameter (a floating EXDATE means
    // local time, not the series' zone), so the parameter travels with them.
    vevent.removeAllProperties(name)
    const byZone = new Map<string | null, ICAL.Time[]>()
    for (const { time, tzid } of kept) {
      const key = tzid
      byZone.set(key, [...(byZone.get(key) ?? []), time])
    }
    for (const [tzid, times] of byZone) {
      const prop = new ICAL.Property(name, vevent)
      prop.setValues(times)
      if (tzid) prop.setParameter('tzid', tzid)
      vevent.addProperty(prop)
    }
  }

  const uid = vevent.getFirstPropertyValue('uid')
  for (const override of comp.getAllSubcomponents('vevent')) {
    if (override === vevent) continue
    const rid = override.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    if (rid && override.getFirstPropertyValue('uid') === uid && !before(rid)) {
      comp.removeSubcomponent(override)
    }
  }
  return comp.toString()
}

/**
 * Write an edit that applies to one event of a series only, as an override
 * VEVENT keyed by the event's RECURRENCE-ID (its slot in the rule, not where
 * it is currently displayed). The series master is left untouched. The override
 * starts as a copy of the one that slot already had, or of the master, so the
 * alarms, attendees and anything else this app does not edit stay on the event.
 */
export function overrideInstanceIcs(
  existingIcs: string,
  seriesUid: string,
  recurrenceId: Date,
  fields: SeriesFields
): string {
  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const master = editableEvent(comp, seriesUid)
  if (!master) throw new Error('No VEVENT found in calendar data')
  const masterStart = master.getFirstProperty('dtstart')
  const uid = master.getFirstPropertyValue('uid') as string

  let base = master
  for (const override of comp.getAllSubcomponents('vevent')) {
    const rid = override.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    if (!rid || override === master) continue
    // Comparing by date is a measured equivalent under the real caller (#218):
    // the client passes `event.recurrenceId ?? event.start`, which for an
    // all-day occurrence is the same local midnight a DATE RECURRENCE-ID
    // answers, so both spellings match. Kept as the defence against an instant
    // that is not midnight, where the two stop agreeing.
    const same = rid.isDate
      ? localDateStamp(rid.toJSDate()) === localDateStamp(recurrenceId)
      : rid.toJSDate().getTime() === recurrenceId.getTime()
    if (same) {
      base = override
      comp.removeSubcomponent(override)
    }
  }

  const override = copyOf(base)
  removeRecurrence(override)
  override.removeAllProperties('recurrence-id')
  override.updatePropertyWithValue('uid', uid)
  applyEditableFields(override, fields)
  applyAbsoluteTimes(comp, override, fields)

  const tzid = tzidOf(masterStart)
  const ridProp = new ICAL.Property('recurrence-id')
  ridProp.setValue(slotAt(masterStart, recurrenceId))
  if (tzid) ridProp.setParameter('tzid', tzid)
  override.addProperty(ridProp)
  comp.addSubcomponent(override)
  return comp.toString()
}

export interface SplitSeries {
  /** The original object, cut before the event. Null when nothing remains. */
  truncated: string | null
  /** The new object with the remaining events. Null when there is no split. */
  created: string | null
}

/**
 * Split a series at `cutoff` (an event's RECURRENCE-ID) to apply an edit to
 * that event and the ones after it.
 *
 * The old object keeps what happened before the cut (truncateSeriesIcs). A new
 * object starts there under a new UID: its DTSTART is the old master moved by
 * the same offset the event was moved by, the rule keeps its UNTIL or drops
 * the COUNT instances already used, and the EXDATEs, RDATEs and overrides from
 * the cut on travel with it, shifted like the series. Cutting at the first
 * event leaves nothing behind, so the result is a plain series edit.
 */
export function splitSeriesIcs(
  existingIcs: string,
  seriesUid: string,
  cutoff: Date,
  fields: SeriesFields,
  newUid: string
): SplitSeries {
  const truncated = truncateSeriesIcs(existingIcs, seriesUid, cutoff)
  if (truncated === null) return { truncated: null, created: null }

  const comp = new ICAL.Component(ICAL.parse(existingIcs))
  const master = editableEvent(comp, seriesUid)
  // Unreachable for the same reason as the DTSTART guard below (#262):
  // truncateSeriesIcs has already thrown on a body with no VEVENT in it, so a
  // split never reads this. Kept as this function's own precondition.
  if (!master) throw new Error('No VEVENT found in calendar data')
  const startProp = master.getFirstProperty('dtstart')
  const masterStart = startProp?.getFirstValue() as ICAL.Time | undefined
  // Unreachable from here, measured for #262: truncateSeriesIcs runs first and
  // returns null for a master with no start, so the split is already over
  // above. Kept because it is the precondition the code below actually has -
  // every line after this dereferences masterStart - and the order of those two
  // calls is not something this function should depend on.
  if (!masterStart) throw new Error('A recurring series needs a DTSTART')

  const uid = master.getFirstPropertyValue('uid') as string
  // The offset applied to the remaining series is the event's new start minus
  // its slot in the rule, so a rule that already had that event moved keeps
  // matching.
  const delta = wallDelta(masterStart, cutoff, fields.start)
  const duration = fields.end.getTime() - fields.start.getTime()

  const created = new ICAL.Component(['vcalendar', [], []])
  created.updatePropertyWithValue('version', '2.0')
  created.updatePropertyWithValue(
    'prodid',
    String(comp.getFirstPropertyValue('prodid') ?? '-//davcloud//EN')
  )
  for (const tz of comp.getAllSubcomponents('vtimezone')) created.addSubcomponent(tz)

  // A copy of the master, so what this app does not edit goes on applying to
  // the events after the cut. The listed dates are added back below.
  const next = copyOf(master)
  for (const name of ['rrule', 'rdate', 'exdate', 'duration']) next.removeAllProperties(name)
  next.updatePropertyWithValue('uid', newUid)
  applyEditableFields(next, fields)
  const tzid = tzidOf(startProp)
  const slot = slotAt(startProp, cutoff)
  if (fields.allDay !== masterStart.isDate) {
    applyAbsoluteTimes(created, next, fields)
  } else {
    // The new series starts at the event being edited (its slot plus the
    // offset), not at the old master's date: the events before the cut stay
    // in the original object.
    const newStart = shiftTime(slot, delta)
    setDateProperty(next, 'dtstart', newStart, tzid)
    // Both ends carry the zone, or the end is floating: a DTSTART pinned to a
    // zone next to a floating DTEND is not a duration, it is two clocks (#216).
    setDateProperty(next, 'dtend', shiftTime(newStart, duration), tzid)
  }

  const masterRule = master.getFirstProperty('rrule')?.getFirstValue() as ICAL.Recur | undefined
  const rule = fields.rrule ?? masterRule?.toString()
  if (rule) {
    const recur = ICAL.Recur.fromString(rule)
    // Only trim the part already lived when the pattern itself was not
    // changed: a new rule starts counting from the new DTSTART.
    if (masterRule) {
      const newStart = next.getFirstPropertyValue('dtstart') as ICAL.Time
      if (typeof recur.count === 'number' && samePattern(recur, masterRule, slot, newStart)) {
        const used = countInstancesBefore(masterRule, masterStart, cutoff)
        recur.count = Math.max(1, recur.count - used)
      }
      moveRule(recur, masterRule, slot, newStart)
    }
    next.updatePropertyWithValue('rrule', recur)
  }

  created.addSubcomponent(next)
  // Turned into a single event: nothing that follows it is left to carry.
  if (fields.rrule === '') return { truncated, created: created.toString() }

  const carryTimes = (name: 'exdate' | 'rdate') => {
    for (const prop of master.getAllProperties(name)) {
      if (prop.type === 'period') continue
      const tzid = tzidOf(prop)
      const kept = (prop.getValues() as ICAL.Time[])
        .filter((t) => t.toJSDate().getTime() >= cutoff.getTime())
        .map((t) => shiftWithSeries(t, delta, masterStart))
      if (!kept.length) continue
      const np = new ICAL.Property(name, next)
      np.setValues(kept)
      if (tzid) np.setParameter('tzid', tzid)
      next.addProperty(np)
    }
  }
  carryTimes('exdate')
  carryTimes('rdate')

  for (const override of comp.getAllSubcomponents('vevent')) {
    if (override === master) continue
    const rid = override.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
    if (!rid || override.getFirstPropertyValue('uid') !== uid) continue
    if (rid.toJSDate().getTime() < cutoff.getTime()) continue
    const moved = new ICAL.Component(override.toJSON())
    if (fields.allDay !== masterStart.isDate) {
      // The remaining series changed kind: an override of the old kind cannot
      // describe anything under the new one.
      continue
    }
    if (rid.toJSDate().getTime() === cutoff.getTime()) {
      // The event being edited is now the new series' DTSTART: its override
      // would be a second copy of the same instance.
      continue
    }
    moved.updatePropertyWithValue('uid', newUid)
    // The slot moves with the series; the time the user gave that event keeps
    // being its own (like any other edit of a single event).
    const movedRid = moved.getFirstProperty('recurrence-id')
    // The else arm is unreachable (#262): the loop above skips any override
    // without a RECURRENCE-ID, so the clone being re-pointed here always has
    // one. Written as a check rather than an assertion because the clone is a
    // separate object from the one that was tested.
    if (movedRid) {
      movedRid.setValue(shiftWithSeries(movedRid.getFirstValue() as ICAL.Time, delta, masterStart))
    }
    created.addSubcomponent(moved)
  }

  return { truncated, created: created.toString() }
}

// ---------- CalDAV client ----------
