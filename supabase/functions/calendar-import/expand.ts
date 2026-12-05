// Reads an iCalendar (.ics) file and lists its events in a time range, expanding repeating events.
import ICAL from 'npm:ical.js@2.1.0'

export type Out = { id: string; sourceId: string; title: string; starts: string; ends: string; allDay: boolean; location: string; notes: string }

const dateOnly = (t: { year: number; month: number; day: number }) =>
  `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`
const minusDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 864e5).toISOString().slice(0, 10)

// deno-lint-ignore no-explicit-any
function occurrence(sourceId: string, ev: any, start: any, end: any, uidSuffix: string): Out {
  const allDay = !!start.isDate
  let starts: string, ends: string
  if (allDay) {
    const s = dateOnly(start)
    // DTEND is the day after the last day; a missing end means one day.
    const e = end ? minusDay(dateOnly(end)) : s
    starts = `${s}T00:00:00Z`
    ends = `${e < s ? s : e}T00:00:00Z`
  } else {
    const s = start.toJSDate() as Date
    const e = end ? (end.toJSDate() as Date) : s
    starts = s.toISOString()
    ends = (e < s ? s : e).toISOString()
  }
  return {
    id: `${sourceId}:${ev.uid}:${uidSuffix}`,
    sourceId,
    title: String(ev.summary ?? '').trim() || '(No title)',
    starts,
    ends,
    allDay,
    location: String(ev.location ?? ''),
    notes: String(ev.description ?? '').slice(0, 2000),
  }
}

export function expand(sourceId: string, text: string, from: Date, to: Date): Out[] {
  const root = new ICAL.Component(ICAL.parse(text))
  for (const tz of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(tz)
  const vevents = root.getAllSubcomponents('vevent')
  const masters = new Map<string, InstanceType<typeof ICAL.Event>>()
  const exceptions: InstanceType<typeof ICAL.Event>[] = []
  for (const v of vevents) {
    const ev = new ICAL.Event(v)
    if (ev.isRecurrenceException()) exceptions.push(ev)
    else masters.set(ev.uid, ev)
  }
  for (const ex of exceptions) {
    const m = masters.get(ex.uid)
    if (m) m.relateException(ex)
  }

  const out: Out[] = []
  const fromT = ICAL.Time.fromJSDate(from, true)
  const toT = ICAL.Time.fromJSDate(to, true)
  for (const ev of masters.values()) {
    if (String(ev.component.getFirstPropertyValue('status') ?? '').toUpperCase() === 'CANCELLED') continue
    if (!ev.startDate) continue
    if (!ev.isRecurring()) {
      const end = ev.endDate ?? ev.startDate
      if (end.compare(fromT) >= 0 && ev.startDate.compare(toT) < 0) out.push(occurrence(sourceId, ev, ev.startDate, ev.endDate, '0'))
      continue
    }
    const it = ev.iterator()
    for (let i = 0, next; i < 2000 && (next = it.next()); i++) {
      if (next.compare(toT) >= 0) break
      const d = ev.getOccurrenceDetails(next)
      if (d.endDate.compare(fromT) < 0) continue
      if (String(d.item.component.getFirstPropertyValue('status') ?? '').toUpperCase() === 'CANCELLED') continue
      out.push(occurrence(sourceId, d.item, d.startDate, d.endDate, next.toString()))
    }
  }
  return out
}

