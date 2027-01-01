// What moving, splitting and overriding a series does to everything around its
// DTSTART: the rule, its end, the listed dates and the properties this app does
// not edit. The zone is Europe/Berlin, pinned by the suite.

import { describe, expect, it } from 'vitest'
import { parseEvents } from './parseEvents'
import { overrideInstanceIcs, patchSeriesIcs, splitSeriesIcs, truncateSeriesIcs } from './series'

const BERLIN = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Berlin',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE'
]

/** A series at 10:00-11:00 Berlin from `day`, plus whatever `extra` adds. */
function series(day: string, rule: string, ...extra: string[]): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:x',
    ...BERLIN,
    'BEGIN:VEVENT',
    'UID:s1',
    'DTSTAMP:20260101T000000Z',
    `DTSTART;TZID=Europe/Berlin:${day}T100000`,
    `DTEND;TZID=Europe/Berlin:${day}T110000`,
    `RRULE:${rule}`,
    'SUMMARY:R',
    ...extra,
    'END:VEVENT',
    'END:VCALENDAR',
    ''
  ].join('\r\n')
}

/** The edit that puts an event at a local day and hour, one hour long. */
function at(month: number, day: number, hour = 10, rrule?: string) {
  return {
    title: 'R',
    start: new Date(2026, month - 1, day, hour),
    end: new Date(2026, month - 1, day, hour + 1),
    allDay: false,
    ...(rrule === undefined ? {} : { rrule })
  }
}

/** Every start of the year, as local "MM-DD HH". */
function starts(ics: string | null): string[] {
  const p = (n: number) => String(n).padStart(2, '0')
  return parseEvents(ics!, 'h')
    .map((e) => e.start)
    .sort((a, b) => a.getTime() - b.getTime())
    .map((d) => `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}`)
}

const line = (ics: string | null, name: string) =>
  ics!
    .replace(/\r\n /g, '')
    .split('\r\n')
    .filter((l) => l.startsWith(name))

const jan = (day: number, hour = 10) => new Date(2026, 0, day, hour)

describe('moving a weekly series to another day', () => {
  const weekly = series(
    '20260105',
    'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
    'EXDATE;TZID=Europe/Berlin:20260112T100000'
  )

  it('moves the days of the rule, so the exclusions still match', () => {
    expect(starts(weekly)).toEqual(['01-05 10', '01-19 10', '01-26 10'])
    const out = patchSeriesIcs(weekly, 's1', at(1, 6), jan(5))
    expect(starts(out)).toEqual(['01-06 10', '01-20 10', '01-27 10'])
  })

  it('moves every day of the list by the same amount', () => {
    const ics = series('20260105', 'FREQ=WEEKLY;BYDAY=MO,WE,SU;COUNT=6')
    const out = patchSeriesIcs(ics, 's1', at(1, 6), jan(5))
    expect(line(out, 'RRULE:').at(-1)).toContain('BYDAY=TU,TH,MO')
    expect(starts(out)).toEqual([
      '01-06 10',
      '01-08 10',
      '01-12 10',
      '01-13 10',
      '01-15 10',
      '01-19 10'
    ])
  })

  it('keeps the weeks together when a day crosses into the next one', () => {
    // Every other week, Monday and Sunday. One day later the Sunday becomes the
    // Monday after, and a week starting on Monday would put it in the week off.
    const ics = series('20260105', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;COUNT=4')
    expect(starts(ics)).toEqual(['01-05 10', '01-11 10', '01-19 10', '01-25 10'])
    const out = patchSeriesIcs(ics, 's1', at(1, 6), jan(5))
    expect(starts(out)).toEqual(['01-06 10', '01-12 10', '01-20 10', '01-26 10'])
  })

  it('moves the days backwards too, from any occurrence', () => {
    const out = patchSeriesIcs(weekly, 's1', at(1, 18), jan(19))
    expect(starts(out)).toEqual(['01-04 10', '01-18 10', '01-25 10'])
  })

  it('leaves the days alone when the user picked them', () => {
    const out = patchSeriesIcs(
      weekly,
      's1',
      at(1, 6, 10, 'FREQ=WEEKLY;BYDAY=TU,FR;COUNT=4'),
      jan(5)
    )
    expect(line(out, 'RRULE:').at(-1)).toContain('BYDAY=TU,FR')
  })

  it('moves the days of the events from the cut on', () => {
    const { truncated, created } = splitSeriesIcs(weekly, 's1', jan(19), at(1, 20), 'n')
    expect(starts(truncated)).toEqual(['01-05 10'])
    expect(starts(created)).toEqual(['01-20 10', '01-27 10'])
  })
})

describe('the end of a series that moves', () => {
  it('moves an UNTIL that is the last event itself', () => {
    const ics = series('20260105', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20260126T090000Z')
    const out = patchSeriesIcs(ics, 's1', at(1, 5, 12), jan(5))
    expect(starts(out)).toEqual(['01-05 12', '01-12 12', '01-19 12', '01-26 12'])
  })

  it('moves an end of day by whole days only', () => {
    // The dialog writes the end as the last second of the day it shows. Two
    // hours later that would be the day after.
    const rule = 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20260126T225959Z'
    const ics = series('20260105', rule)
    expect(line(patchSeriesIcs(ics, 's1', at(1, 5, 12, rule), jan(5)), 'RRULE:').at(-1)).toContain(
      'UNTIL=20260126T225959Z'
    )
    expect(starts(patchSeriesIcs(ics, 's1', at(1, 6, 10, rule), jan(5)))).toEqual([
      '01-06 10',
      '01-13 10',
      '01-20 10',
      '01-27 10'
    ])
  })

  it('does not bring back the event a split had cut off', () => {
    const ics = series('20260105', 'FREQ=WEEKLY;BYDAY=MO;COUNT=6')
    const { truncated } = splitSeriesIcs(ics, 's1', jan(26), at(1, 26), 'n')
    // What the dialog sends when only the title changes: the same date, as the
    // end of that day.
    const out = patchSeriesIcs(
      truncated!,
      's1',
      at(1, 5, 10, 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20260126T225959Z'),
      jan(5)
    )
    expect(starts(out)).toEqual(['01-05 10', '01-12 10', '01-19 10'])
  })

  it('takes the end the user picked as it is', () => {
    const ics = series('20260105', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20260126T225959Z')
    const out = patchSeriesIcs(
      ics,
      's1',
      at(1, 6, 10, 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20260113T225959Z'),
      jan(5)
    )
    expect(starts(out)).toEqual(['01-06 10', '01-13 10'])
  })

  it('moves the extra dates with the rest', () => {
    const ics = series(
      '20260105',
      'FREQ=WEEKLY;BYDAY=MO;COUNT=2',
      'RDATE;TZID=Europe/Berlin:20260114T100000'
    )
    expect(starts(patchSeriesIcs(ics, 's1', at(1, 5, 12), jan(5)))).toEqual([
      '01-05 12',
      '01-12 12',
      '01-14 12'
    ])
  })

  it('counts only the events left when the dialog sends the rule in its own order', () => {
    // The stored rule reads back as FREQ;COUNT;BYDAY and the dialog writes
    // FREQ;BYDAY;COUNT. They are the same rule.
    const ics = series('20260105', 'FREQ=WEEKLY;BYDAY=MO;COUNT=6')
    const { created } = splitSeriesIcs(
      ics,
      's1',
      jan(26),
      at(1, 26, 10, 'FREQ=WEEKLY;BYDAY=MO;COUNT=6'),
      'n'
    )
    expect(starts(created)).toEqual(['01-26 10', '02-02 10', '02-09 10'])
  })

  it('counts only the events left when the rule named no day', () => {
    const ics = series('20260105', 'FREQ=WEEKLY;COUNT=6')
    const { created } = splitSeriesIcs(
      ics,
      's1',
      jan(26),
      at(1, 27, 10, 'FREQ=WEEKLY;BYDAY=TU;COUNT=6'),
      'n'
    )
    expect(starts(created)).toEqual(['01-27 10', '02-03 10', '02-10 10'])
  })
})

describe('a clock change between the two dates', () => {
  const daily = series('20260302', 'FREQ=DAILY;COUNT=40')

  it('keeps the hour of the whole series', () => {
    const out = patchSeriesIcs(daily, 's1', at(3, 30), new Date(2026, 2, 27, 10))
    expect(starts(out)[0]).toBe('03-05 10')
    expect(new Set(starts(out).map((s) => s.slice(-2)))).toEqual(new Set(['10']))
  })

  it('keeps the hour of the events from the cut on', () => {
    const { created } = splitSeriesIcs(daily, 's1', new Date(2026, 2, 27, 10), at(3, 30), 'n')
    expect(starts(created)[0]).toBe('03-30 10')
  })

  it('moves an exclusion stored in UTC by the clock of the series', () => {
    const ics = series('20260302', 'FREQ=DAILY;COUNT=40', 'EXDATE:20260327T090000Z')
    const out = patchSeriesIcs(ics, 's1', at(3, 5), new Date(2026, 2, 2, 10))
    expect(starts(out)).not.toContain('03-30 10')
    expect(starts(out)).toHaveLength(39)
  })

  it('leaves no gap in an all-day series cut the day after', () => {
    const ics = series('20260302', 'FREQ=DAILY;COUNT=40')
      .replace('DTSTART;TZID=Europe/Berlin:20260302T100000', 'DTSTART;VALUE=DATE:20260302')
      .replace('DTEND;TZID=Europe/Berlin:20260302T110000', 'DTEND;VALUE=DATE:20260303')
    const out = truncateSeriesIcs(ics, 's1', new Date(2026, 2, 30))
    expect(line(out, 'RRULE:').at(-1)).toContain('UNTIL=20260329')
  })
})

describe('turning the repetition off', () => {
  const ics = series(
    '20260105',
    'FREQ=WEEKLY;BYDAY=MO;COUNT=6',
    'EXDATE;TZID=Europe/Berlin:20260112T100000',
    'RDATE;TZID=Europe/Berlin:20260114T100000'
  )

  it('leaves one event when it is for all of them', () => {
    const edited = overrideInstanceIcs(ics, 's1', jan(19), at(1, 19, 15))
    expect(starts(patchSeriesIcs(edited, 's1', at(1, 5, 10, ''), jan(5)))).toEqual(['01-05 10'])
  })

  it('leaves one event after the cut when it is for the following', () => {
    const edited = overrideInstanceIcs(ics, 's1', jan(26), at(1, 26, 15))
    const { truncated, created } = splitSeriesIcs(edited, 's1', jan(19), at(1, 19, 10, ''), 'n')
    expect(starts(truncated)).toEqual(['01-05 10', '01-14 10'])
    expect(starts(created)).toEqual(['01-19 10'])
  })
})

describe('what the app does not edit, when only part of a series changes', () => {
  const foreign = [
    'CATEGORIES:work',
    'COLOR:red',
    'URL:https://example.org/',
    'ORGANIZER:mailto:ana@example.org',
    'ATTENDEE;PARTSTAT=ACCEPTED:mailto:luis@example.org',
    'X-KEEP:1',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT10M',
    'END:VALARM'
  ]
  const ics = series('20260105', 'FREQ=WEEKLY;BYDAY=MO;COUNT=6', ...foreign)
  const event = (body: string | null, n: number) =>
    body!.replace(/\r\n /g, '').split('BEGIN:VEVENT\r\n')[n].split('\r\n')

  it('keeps it on the event edited alone', () => {
    const out = overrideInstanceIcs(ics, 's1', jan(19), at(1, 19, 12))
    expect(event(out, 2)).toEqual(expect.arrayContaining(foreign))
    expect(event(out, 2).some((l) => /^(RRULE|EXDATE|RDATE)/.test(l))).toBe(false)
    expect(event(out, 1)).toEqual(expect.arrayContaining(event(ics, 1).slice(0, -3)))
  })

  it('keeps what an already edited event had of its own', () => {
    const first = overrideInstanceIcs(ics, 's1', jan(19), at(1, 19, 12)).replace(
      /X-KEEP:1(?![\s\S]*X-KEEP:1)/,
      'X-KEEP:2'
    )
    const again = overrideInstanceIcs(first, 's1', jan(19), at(1, 19, 13))
    expect(again.match(/X-KEEP:\d/g)).toEqual(['X-KEEP:1', 'X-KEEP:2'])
    expect(starts(again)[2]).toBe('01-19 13')
  })

  it('keeps it on the events from the cut on', () => {
    const { created } = splitSeriesIcs(ics, 's1', jan(19), at(1, 19, 12), 'n')
    expect(event(created, 1)).toEqual(expect.arrayContaining(foreign))
  })
})

describe('a series in a zone only its own file defines', () => {
  const ics = series('20260105', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4').replaceAll(
    'Europe/Berlin',
    'W. Europe Standard Time'
  )

  it('can have one event edited', () => {
    const out = overrideInstanceIcs(ics, 's1', jan(19), at(1, 19, 15))
    expect(line(out, 'RECURRENCE-ID')).toEqual([
      'RECURRENCE-ID;TZID=W. Europe Standard Time:20260119T100000'
    ])
    expect(starts(out)).toEqual(['01-05 10', '01-12 10', '01-19 15', '01-26 10'])
  })

  it('can be split', () => {
    const { truncated, created } = splitSeriesIcs(ics, 's1', jan(19), at(1, 19, 15), 'n')
    expect(starts(truncated)).toEqual(['01-05 10', '01-12 10'])
    expect(starts(created)).toEqual(['01-19 15', '01-26 15'])
  })
})
