import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { MapPin } from 'lucide-react'
import type { CalEvent, CalSource } from '../lib/supabase'
import { addDays, clock, dayKey, formatDay, formatTime, zonedToDate } from '../lib/time'

type Shown = CalEvent & { source?: CalSource }

/** Height of one hour, in pixels. */
const HOUR = 52
const MIN_BLOCK = 22

type Placed = { e: Shown; top: number; bottom: number; col: number; cols: number; startsBefore: boolean; endsAfter: boolean }

/**
 * Places a day's timed events: each block spans its minutes, and events that overlap share the width in columns
 * (a group of overlapping events gets as many columns as it needs at its busiest).
 */
function layout(list: Shown[], day: string, zone: string): Placed[] {
  const dayStart = zonedToDate(day, '00:00', zone).getTime()
  const dayEnd = zonedToDate(addDays(day, 1), '00:00', zone).getTime()
  const items = list
    .filter((e) => !e.allDay)
    .map((e) => {
      const s = new Date(e.starts).getTime()
      const en = Math.max(new Date(e.ends).getTime(), s)
      const top = (Math.max(s, dayStart) - dayStart) / 60000
      const bottom = (Math.min(en, dayEnd) - dayStart) / 60000
      // A block is at least tall enough to read, so a 5-minute call still shows its name.
      return { e, top, bottom: Math.max(bottom, top + (MIN_BLOCK / HOUR) * 60), startsBefore: s < dayStart, endsAfter: en > dayEnd, col: 0, cols: 1 }
    })
    .filter((x) => x.top < 24 * 60)
    .sort((a, b) => a.top - b.top || b.bottom - a.bottom)

  let group: typeof items = []
  let groupEnd = -1
  let columns: number[] = []
  const close = () => {
    for (const x of group) x.cols = columns.length
    group = []
    columns = []
  }
  for (const x of items) {
    if (x.top >= groupEnd) close()
    let c = columns.findIndex((end) => end <= x.top)
    if (c < 0) {
      c = columns.length
      columns.push(x.bottom)
    } else columns[c] = x.bottom
    x.col = c
    group.push(x)
    groupEnd = Math.max(groupEnd, x.bottom)
  }
  close()
  return items
}

type Props = {
  days: string[]
  today: string
  zone: string
  byDay: Map<string, Shown[]>
  onOpen: (e: Shown) => void
  onNew: (day: string, time?: string) => void
  onDay: (day: string) => void
}

/** Days side by side on an hourly grid (week and day views). */
export function TimeGrid({ days, today, zone, byDay, onOpen, onNew, onDay }: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(t)
  }, [])

  const placed = useMemo(() => new Map(days.map((d) => [d, layout(byDay.get(d) ?? [], d, zone)])), [days, byDay, zone])
  const allDay = useMemo(() => new Map(days.map((d) => [d, (byDay.get(d) ?? []).filter((e) => e.allDay)])), [days, byDay])
  const hasAllDay = [...allDay.values()].some((l) => l.length)

  // Open at the current time when today is shown, otherwise at the first event (or 8 AM).
  const key = days.join()
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    let minutes = 8 * 60
    if (days.includes(today)) {
      const [h, m] = clock(new Date(), zone).split(':').map(Number)
      minutes = h * 60 + m - 90
    } else {
      const first = Math.min(...days.flatMap((d) => (placed.get(d) ?? []).map((p) => p.top)))
      if (Number.isFinite(first)) minutes = first - 30
    }
    el.scrollTop = Math.max(0, (minutes / 60) * HOUR)
    // Only when the days change, not on every data refresh.
  }, [key, zone]) // eslint-disable-line react-hooks/exhaustive-deps

  const nowMinutes = (() => {
    const [h, m] = clock(now, zone).split(':').map(Number)
    return h * 60 + m
  })()

  const clickSlot = (day: string) => (ev: MouseEvent<HTMLDivElement>) => {
    if (ev.target !== ev.currentTarget) return
    const y = ev.nativeEvent.offsetY
    const minutes = Math.max(0, Math.min(23 * 60 + 30, Math.floor((y / HOUR) * 2) * 30))
    onNew(day, `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`)
  }

  const style = { '--hour': `${HOUR}px`, '--days': days.length } as CSSProperties
  return (
    <div className="tg" style={style}>
      <div className="tg-head">
        <div className="tg-gutter" />
        {days.map((d) => (
          <button key={d} className={`tg-dayhead ${d === today ? 'today' : ''}`} onClick={() => onDay(d)} title="Show this day">
            <span className="tg-dow">{formatDay(d, { weekday: 'short' })}</span>
            <span className="tg-num">{Number(d.slice(8))}</span>
          </button>
        ))}
      </div>

      {hasAllDay && (
        <div className="tg-allday">
          <div className="tg-gutter"><span>All day</span></div>
          {days.map((d) => (
            <div key={d} className="tg-allday-cell">
              {allDay.get(d)!.map((e) => (
                <button
                  key={e.id}
                  className={`tg-allday-chip k-${e.kind} ${e.source ? 'ext' : ''}`}
                  style={e.source ? ({ '--k': e.source.color } as CSSProperties) : undefined}
                  onClick={() => onOpen(e)}
                  title={e.source ? `${e.title} · ${e.source.name}` : e.title}
                >
                  <span className="truncate">{e.title}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}

      <div className="tg-scroll" ref={scroller}>
        <div className="tg-body">
          <div className="tg-gutter tg-hours" aria-hidden>
            {Array.from({ length: 24 }, (_, h) => (
              <span key={h} style={{ top: h * HOUR }}>{h === 0 ? '' : formatTime(zonedToDate(today, `${String(h).padStart(2, '0')}:00`, zone), zone).replace(':00', '')}</span>
            ))}
          </div>
          {days.map((d) => (
            <div key={d} className={`tg-col ${d === today ? 'today' : ''}`} onClick={clickSlot(d)}>
              {placed.get(d)!.map(({ e, top, bottom, col, cols, startsBefore, endsAfter }) => {
                const height = ((bottom - top) / 60) * HOUR
                const tall = height >= 44
                const s = new Date(e.starts)
                const en = new Date(e.ends)
                const time = `${formatTime(s, zone)} – ${formatTime(en, zone)}`
                const crosses = dayKey(s, zone) !== dayKey(new Date(en.getTime() - 1), zone)
                return (
                  <button
                    key={e.id}
                    className={`tg-event k-${e.kind} ${e.source ? 'ext' : ''} ${tall ? '' : 'short'} ${startsBefore ? 'cont-top' : ''} ${endsAfter ? 'cont-bottom' : ''}`}
                    style={{
                      top: (top / 60) * HOUR,
                      height: height - 2,
                      left: `calc(${(col / cols) * 100}% + 2px)`,
                      width: `calc(${100 / cols}% - 4px)`,
                      ...(e.source ? { '--k': e.source.color } : {}),
                    } as CSSProperties}
                    onClick={() => onOpen(e)}
                    title={`${e.title}\n${time}${e.location ? `\n${e.location}` : ''}${e.source ? `\n${e.source.name}` : ''}`}
                  >
                    <strong className="tg-title">{e.title}</strong>
                    <span className="tg-time">{crosses && startsBefore ? `until ${formatTime(en, zone)}` : time}</span>
                    {tall && height >= 76 && e.location && <span className="tg-loc"><MapPin size={11} /> {e.location}</span>}
                  </button>
                )
              })}
              {d === today && <div className="tg-now" style={{ top: (nowMinutes / 60) * HOUR }} aria-hidden />}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
