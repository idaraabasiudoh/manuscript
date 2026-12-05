import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { NotificationBell } from '../components/Notifications'
import {
  ArrowLeft, CalendarDays, Camera, Check, ChevronLeft, ChevronRight, Clapperboard, Copy, Download, Flag, Globe,
  ChevronDown, Columns3, List, MapPin, Square, Plus, RefreshCw, Trash2, UserPlus, Users, X, type LucideIcon,
} from 'lucide-react'
import { AuthCard } from '../components/AuthCard'
import { TimeGrid } from '../components/TimeGrid'
import { Close, Logo, ThemeToggle } from '../components/Icons'
import { useAuth } from '../lib/auth'
import {
  addCalendarSource, calendarPeople, leaveEvent, listPeopleEvents, searchUsers, calendarFeedToken, calendarFeedUrl, deleteCalendarSource, deleteEvent, listCalendarSources, listEvents,
  listExternalEvents, listMyProjects, saveEvent, type CalSource, type CalEvent, type EventInput, type EventKind, type ProjectSummary,
} from '../lib/supabase'
import { addDays, allZones, weekday, browserZone, clock, dayKey, formatDay, formatTime, monthGrid, monthOf, zonedToDate, zoneLabel } from '../lib/time'
import { load, save } from '../lib/util'

const KINDS: { id: EventKind; label: string; icon: LucideIcon }[] = [
  { id: 'script', label: 'Script', icon: Clapperboard },
  { id: 'shoot', label: 'Shoot', icon: Camera },
  { id: 'meeting', label: 'Meeting', icon: Users },
  { id: 'deadline', label: 'Deadline', icon: Flag },
  { id: 'other', label: 'Other', icon: CalendarDays },
]
const kindOf = (k: EventKind) => KINDS.find((x) => x.id === k) ?? KINDS[4]

/** The days an event covers, in the viewer's timezone. */
function span(e: CalEvent, zone: string): [string, string] {
  if (e.allDay) return [e.starts.slice(0, 10), e.ends.slice(0, 10)]
  const start = new Date(e.starts)
  const end = new Date(Math.max(start.getTime(), new Date(e.ends).getTime() - 1))
  return [dayKey(start, zone), dayKey(end, zone)]
}

/** An event on the page: one of yours, or (with `source`) one from another calendar, read-only. */
type Shown = CalEvent & { source?: CalSource }

const PERSON_COLORS = ['#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#c026d3', '#ca8a04']

/** Pick whose calendars show: you, and people you work with. A dropdown checklist. */
function PeoplePicker({ me, showMine, setShowMine, known, people, setPeople, color }: {
  me: string | null; showMine: boolean; setShowMine: (v: boolean) => void; known: string[]; people: string[]; setPeople: (v: string[]) => void; color: (u: string) => string
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (ev: MouseEvent) => box.current && !box.current.contains(ev.target as Node) && setOpen(false)
    const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', off)
    window.addEventListener('keydown', esc)
    return () => (document.removeEventListener('mousedown', off), window.removeEventListener('keydown', esc))
  }, [open])
  const picked = people.filter((u) => known.includes(u))
  const toggle = (u: string) => setPeople(people.includes(u) ? people.filter((x) => x !== u) : [...people, u])
  const needle = q.trim().toLowerCase().replace(/^@/, '')
  const found = useUserSearch(needle)
  // People you work with, then (when searching) anyone else whose username matches, plus whoever is already picked.
  const list = [...new Set([...people, ...known, ...found])].filter((u) => !needle || u.toLowerCase().includes(needle))
  return (
    <div className="cal-people" ref={box}>
      <button className={`btn ${picked.length ? 'on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Show other people's calendars">
        <Users size={15} /> <span className="hide-sm">People</span>
        {picked.length > 0 && (
          <span className="cal-people-dots">{picked.slice(0, 4).map((u) => <span key={u} style={{ background: color(u) }} />)}</span>
        )}
      </button>
      {open && (
        <div className="cal-people-menu" role="menu">
          <p className="cal-people-hint">Whose calendars to show</p>
          <label className="cal-people-row">
            <input type="checkbox" checked={showMine} onChange={(ev) => setShowMine(ev.target.checked)} />
            <span className="cal-people-swatch" style={{ background: 'var(--accent)' }} />
            <span className="truncate">Me{me ? ` (@${me})` : ''}</span>
          </label>
          <input className="cal-people-search" value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="Search people by @username" autoFocus aria-label="Search people" />
          <div className="cal-people-list">
            {list.map((u) => (
              <label key={u} className="cal-people-row">
                <input type="checkbox" checked={people.includes(u)} onChange={() => toggle(u)} />
                <span className="cal-people-swatch" style={{ background: people.includes(u) ? color(u) : 'var(--line-strong)' }} />
                <span className="truncate">@{u}</span>
                {!known.includes(u) && <span className="cal-people-note">not shared</span>}
              </label>
            ))}
            {needle.length >= 2 && list.length === 0 && <p className="muted cal-fine">No one called @{needle}</p>}
          </div>
          {known.length === 0 && !needle && <p className="muted cal-fine">Search for someone, or people you share a project or an event with show up here.</p>}
          {people.some((u) => !known.includes(u)) && <p className="muted cal-fine">“Not shared” means you don't work together yet: add them to an event or project to see their calendar.</p>}
          {picked.length > 0 && <p className="muted cal-fine">You see their events as Busy, with details only for events you're on.</p>}
        </div>
      )}
    </div>
  )
}

/** Usernames matching `q` (2+ characters), fetched as you type. */
function useUserSearch(q: string) {
  const [found, setFound] = useState<string[]>([])
  useEffect(() => {
    if (q.length < 2) return setFound([])
    let stale = false
    const t = setTimeout(() => searchUsers(q).then((r) => !stale && setFound(r), () => {}), 200)
    return () => {
      stale = true
      clearTimeout(t)
    }
  }, [q])
  return found
}

/** Add Manuscript users to an event by @username. */
function GuestPicker({ guests, setGuests, known }: { guests: string[]; setGuests: (g: string[]) => void; known: string[] }) {
  const [q, setQ] = useState('')
  const add = (raw: string) => {
    const u = raw.trim().replace(/^@/, '').toLowerCase()
    if (u && !guests.some((g) => g.toLowerCase() === u)) setGuests([...guests, u])
    setQ('')
  }
  const needle = q.trim().replace(/^@/, '').toLowerCase()
  const found = useUserSearch(needle)
  const matches = needle ? [...new Set([...known, ...found])].filter((u) => u.toLowerCase().includes(needle) && !guests.includes(u)).slice(0, 6) : []
  return (
    <div className="cal-guests">
      {guests.map((g) => (
        <span key={g} className="cal-guest">@{g}<button type="button" onClick={() => setGuests(guests.filter((x) => x !== g))} aria-label={`Remove @${g}`}><X size={12} /></button></span>
      ))}
      <span className="cal-guest-input">
        <UserPlus size={15} />
        <input
          value={q}
          onChange={(ev) => setQ(ev.target.value)}
          onKeyDown={(ev) => {
            if ((ev.key === 'Enter' || ev.key === ',') && q.trim()) (ev.preventDefault(), add(matches[0] ?? q))
            if (ev.key === 'Backspace' && !q && guests.length) setGuests(guests.slice(0, -1))
          }}
          onBlur={() => q.trim() && add(q)}
          placeholder={guests.length ? 'Add another' : 'Add people by @username'}
          aria-label="Add a guest"
        />
      </span>
      {matches.length > 0 && (
        <div className="cal-guest-suggest">
          {matches.map((u) => <button type="button" key={u} onMouseDown={(ev) => (ev.preventDefault(), add(u))}>@{u}</button>)}
        </div>
      )}
    </div>
  )
}

const SOURCE_COLORS = ['#0b8043', '#3f51b5', '#d50000', '#f4511e', '#8e24aa', '#039be5', '#616161', '#e67c73']

const VIEWS = ['day', 'week', 'month', 'list'] as const
type View = (typeof VIEWS)[number]

/** "Dec 7 – 13, 2026", "Dec 29, 2026 – Jan 4, 2027" */
function rangeLabel(a: string, b: string) {
  if (a.slice(0, 4) !== b.slice(0, 4)) return `${formatDay(a, { day: 'numeric', month: 'short', year: 'numeric' })} – ${formatDay(b, { day: 'numeric', month: 'short', year: 'numeric' })}`
  if (a.slice(0, 7) !== b.slice(0, 7)) return `${formatDay(a, { day: 'numeric', month: 'short' })} – ${formatDay(b, { day: 'numeric', month: 'short', year: 'numeric' })}`
  return `${formatDay(a, { month: 'long' })} ${Number(a.slice(8))} – ${Number(b.slice(8))}, ${a.slice(0, 4)}`
}

type Draft = { id: string | null; event: EventInput & { projectTitle?: string | null } }

export function CalendarPage() {
  const { ready, session, profile } = useAuth()
  const [zone, setZone] = useState(() => {
    const z = load<string>('calendar:zone', '')
    return z && allZones().includes(z) ? z : browserZone()
  })
  const today = dayKey(new Date(), zone)
  /** The day the page is looking at; the month, week or day shown is the one around it. */
  // Opened from a notification: show that event's day and open it.
  const [params, setParams] = useSearchParams()
  const linked = useRef({ id: params.get('event'), at: params.get('at') })
  const [focus, setFocus] = useState(() => (linked.current.at && !isNaN(Date.parse(linked.current.at)) ? dayKey(new Date(linked.current.at), zone) : today))
  const month = monthOf(focus)
  const setMonth = (m: string) => setFocus(m === monthOf(today) ? today : `${m}-01`)
  const [view, setView] = useState<View>(() => {
    if (linked.current.id) return 'day'
    const v = load<string>('calendar:view', '')
    return (VIEWS as readonly string[]).includes(v) ? (v as View) : 'week'
  })
  const [narrow, setNarrow] = useState(() => window.innerWidth < 640)
  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < 640)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  /** Days in the week and day views: a Monday-to-Sunday week, three days on phones, or one day. */
  const days = useMemo(() => {
    if (view === 'day') return [focus]
    if (view !== 'week') return []
    if (narrow) return [focus, addDays(focus, 1), addDays(focus, 2)]
    const monday = addDays(focus, -((weekday(focus) + 6) % 7))
    return Array.from({ length: 7 }, (_, i) => addDays(monday, i))
  }, [view, focus, narrow])
  const [events, setEvents] = useState<CalEvent[] | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [syncOpen, setSyncOpen] = useState(false)
  const [sources, setSources] = useState<CalSource[]>([])
  const [external, setExternal] = useState<Shown[]>([])
  const [sourceErrors, setSourceErrors] = useState<Record<string, string>>({})
  const [viewing, setViewing] = useState<Shown | null>(null)
  // Whose calendars are on the page: you (unless switched off) and the people you picked.
  const [showMine, setShowMine] = useState(() => load('calendar:me', true))
  const [people, setPeople] = useState<string[]>(() => load<string[]>('calendar:people', []))
  const [known, setKnown] = useState<string[]>([])
  const [others, setOthers] = useState<Shown[]>([])
  useEffect(() => save('calendar:me', showMine), [showMine])
  useEffect(() => save('calendar:people', people), [people])
  useEffect(() => {
    if (session) calendarPeople().then(setKnown, () => {})
  }, [session])
  const personColor = useCallback((u: string) => PERSON_COLORS[Math.max(0, people.indexOf(u)) % PERSON_COLORS.length], [people])

  useEffect(() => {
    document.title = 'Calendar · Manuscript'
  }, [])
  useEffect(() => save('calendar:zone', zone), [zone])
  useEffect(() => save('calendar:view', view), [view])

  const grid = useMemo(() => monthGrid(month), [month])
  // Month view loads the visible grid; the list shows the month and the next two.
  const range = useMemo(() => {
    const first = view === 'month' ? grid[0] : view === 'list' ? `${month}-01` : days[0]
    const last = view === 'month' ? grid[41] : view === 'list' ? addDays(`${month}-01`, 92) : days[days.length - 1]
    return [zonedToDate(addDays(first, -1), '00:00', zone), zonedToDate(addDays(last, 2), '00:00', zone)] as const
  }, [grid, month, view, zone, days])

  const reload = useCallback(() => {
    if (!session) return
    listEvents(range[0], range[1]).then(
      (e) => (setEvents(e), setError('')),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    )
  }, [range, session])
  useEffect(reload, [reload])
  useEffect(() => {
    const id = linked.current.id
    if (!id || !events) return
    linked.current.id = null
    setParams({}, { replace: true })
    const e = events.find((x) => x.id === id)
    if (e) setViewing(e)
  }, [events, setParams])

  const loadSources = useCallback(() => {
    if (session) listCalendarSources().then(setSources, () => {})
  }, [session])
  useEffect(loadSources, [loadSources])

  // Other calendars load separately (they can be slower) and never block your own events.
  useEffect(() => {
    if (!session || !sources.length) return setExternal([])
    let stale = false
    listExternalEvents(range[0], range[1]).then(
      ({ events, errors }) => {
        if (stale) return
        const byId = new Map(sources.map((x) => [x.id, x]))
        setExternal(
          events.flatMap((e) => {
            const source = byId.get(e.sourceId)
            return source ? [{ ...e, kind: 'other' as const, timezone: '', projectId: null, source }] : []
          }),
        )
        setSourceErrors(Object.fromEntries(errors.map((x) => [x.sourceId, x.message])))
      },
      () => {},
    )
    return () => {
      stale = true
    }
  }, [range, session, sources])

  useEffect(() => {
    const picked = people.filter((u) => known.includes(u))
    if (!session || !picked.length) return setOthers([])
    let stale = false
    listPeopleEvents(picked, range[0], range[1]).then(
      (list) => {
        if (stale) return
        setOthers(
          list.map((e) => ({
            ...e,
            id: `${e.person}:${e.id}`,
            title: e.busy ? 'Busy' : e.title,
            source: { id: `@${e.person}`, name: `@${e.person}`, color: personColor(e.person!), url: '', created: '' },
          })),
        )
      },
      () => {},
    )
    return () => {
      stale = true
    }
  }, [range, session, people, known, personColor])

  const byDay = useMemo(() => {
    const map = new Map<string, Shown[]>()
    const own = showMine ? [...(events ?? []), ...external] : []
    // Someone else's event you're also on shows once, as yours.
    const ownIds = new Set(own.map((e) => e.id))
    const theirs = others.filter((e) => !ownIds.has(e.id.slice(e.id.indexOf(':') + 1)))
    for (const e of [...own, ...theirs]) {
      const [a, b] = span(e, zone)
      for (let d = a, i = 0; d <= b && i < 62; d = addDays(d, 1), i++) map.set(d, [...(map.get(d) ?? []), e])
    }
    for (const list of map.values()) list.sort((x, y) => Number(y.allDay) - Number(x.allDay) || x.starts.localeCompare(y.starts))
    return map
  }, [events, external, others, showMine, zone])

  const newEvent = (day = today, time?: string) => {
    const now = new Date()
    const hour = day === today ? Math.min(22, Number(clock(now, zone).slice(0, 2)) + 1) : 10
    const starts = zonedToDate(day, time ?? `${String(hour).padStart(2, '0')}:00`, zone)
    setDraft({
      id: null,
      event: { title: '', kind: 'shoot', starts: starts.toISOString(), ends: new Date(starts.getTime() + 3600e3).toISOString(), allDay: false, timezone: zone, location: '', notes: '', projectId: null, guests: [] },
    })
  }

  const move = (n: number) => {
    if (view === 'week') setFocus(addDays(focus, n * (narrow ? 3 : 7)))
    else if (view === 'day') setFocus(addDays(focus, n))
    else setMonth(monthOf(addDays(`${month}-15`, n * 30)))
  }
  const open = (e: Shown) => (e.source || e.mine === false ? setViewing(e) : setDraft({ id: e.id, event: e }))

  if (ready && !session)
    return (
      <div className="settings">
        <header className="settings-top">
          <Link to="/" className="btn"><ArrowLeft size={16} /> Home</Link>
          <ThemeToggle />
        </header>
        <main className="settings-main">
          <h1 className="settings-title">Calendar</h1>
          <p className="muted">Sign in to plan scripts, shoots and meetings, and sync them to Apple or Google Calendar.</p>
          <AuthCard />
        </main>
      </div>
    )

  const monthLabel = formatDay(`${month}-01`, { month: 'long', year: 'numeric' })
  const title =
    view === 'day'
      ? formatDay(focus, { weekday: 'long', day: 'numeric', month: 'long' })
      : view === 'week' && days.length
        ? rangeLabel(days[0], days[days.length - 1])
        : monthLabel
  const listDays = view === 'list'
    ? [...byDay.keys()].filter((d) => d >= (month === monthOf(today) ? today : `${month}-01`)).sort().slice(0, 120)
    : []

  return (
    <div className="cal">
      <header className="cal-top">
        <div className="cal-top-start">
          <Link to="/" className="icon-btn" aria-label="Home" title="Home"><ArrowLeft size={18} /></Link>
          <Logo />
        </div>
        <div className="cal-top-end">
          <label className="cal-zone" title="Timezone: every time on this page is shown in it">
            <Globe size={15} />
            <select value={zone} onChange={(e) => setZone(e.target.value)} aria-label="Timezone">
              {allZones().map((z) => (
                <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>
              ))}
            </select>
            <span className="cal-zone-off">{zoneLabel(zone)}</span>
          </label>
          <button className="btn" onClick={() => setSyncOpen(true)}><RefreshCw size={15} /> <span className="hide-sm">Sync</span></button>
          <NotificationBell />
          <ThemeToggle />
        </div>
      </header>

      <main className="cal-main">
        <div className="cal-head">
          <div className="cal-title-row">
            <h1 className="cal-title">{title}</h1>
            <span className="cal-arrows">
              <button className="icon-btn" onClick={() => move(-1)} aria-label="Previous"><ChevronLeft size={18} /></button>
              <button className="icon-btn" onClick={() => move(1)} aria-label="Next"><ChevronRight size={18} /></button>
            </span>
          </div>
          <div className="cal-nav">
            <button className="btn" onClick={() => setFocus(today)}>Today</button>
            <div className="segmented" role="group" aria-label="View">
              <button className={view === 'day' ? 'on' : ''} onClick={() => setView('day')} title="Day"><Square size={14} /> <span className="hide-sm">Day</span></button>
              <button className={view === 'week' ? 'on' : ''} onClick={() => setView('week')} title={narrow ? '3 days' : 'Week'}><Columns3 size={14} /> <span className="hide-sm">Week</span></button>
              <button className={view === 'month' ? 'on' : ''} onClick={() => setView('month')} title="Month"><CalendarDays size={14} /> <span className="hide-sm">Month</span></button>
              <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} title="List"><List size={14} /> <span className="hide-sm">List</span></button>
            </div>
            <PeoplePicker me={profile?.username ?? null} showMine={showMine} setShowMine={setShowMine} known={known} people={people} setPeople={setPeople} color={personColor} />
            <button className="btn primary" onClick={() => newEvent()}><Plus size={16} /> <span className="hide-sm">New event</span></button>
          </div>
        </div>

        {error && <p className="cal-error">{error}</p>}

        {view === 'week' || view === 'day' ? (
          <TimeGrid
            days={days}
            today={today}
            zone={zone}
            byDay={byDay}
            onOpen={open}
            onNew={newEvent}
            onDay={(d) => (setFocus(d), setView('day'))}
          />
        ) : view === 'month' ? (
          <div className="cal-grid" role="grid" aria-label={monthLabel}>
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="cal-dow">{d}</div>)}
            {grid.map((d) => {
              const list = byDay.get(d) ?? []
              return (
                <div
                  key={d}
                  className={`cal-day ${monthOf(d) !== month ? 'other' : ''} ${d === today ? 'today' : ''}`}
                  onClick={(e) => e.target === e.currentTarget && (list.length && narrow ? (setFocus(d), setView('day')) : newEvent(d))}
                  role="gridcell"
                >
                  <button className="cal-date" onClick={() => (list.length && narrow ? (setFocus(d), setView('day')) : newEvent(d))} aria-label={`Add an event on ${formatDay(d, { dateStyle: 'full' })}`}>
                    {Number(d.slice(8))}
                  </button>
                  {list.slice(0, 3).map((e) => (
                    <button
                      key={e.id}
                      className={`cal-chip k-${e.kind} ${e.allDay ? 'all' : ''} ${e.source ? 'ext' : ''}`}
                      style={e.source ? ({ '--k': e.source.color } as CSSProperties) : undefined}
                      onClick={() => open(e)}
                      title={e.source ? `${e.title} · ${e.source.name}` : e.title}
                    >
                      {!e.allDay && span(e, zone)[0] === d && <span className="cal-chip-time">{formatTime(new Date(e.starts), zone)}</span>}
                      <span className="truncate">{e.title}</span>
                    </button>
                  ))}
                  {list.length > 3 && (
                    <button className="cal-more" onClick={() => (setFocus(d), setView('day'))}>+{list.length - 3} more</button>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="cal-list">
            {events && listDays.length === 0 && (
              <div className="cal-empty">
                <CalendarDays size={28} strokeWidth={1.4} />
                <strong>Nothing planned yet</strong>
                <span className="muted">Add script deadlines, shoot days and meetings.</span>
                <button className="btn primary" onClick={() => newEvent()}><Plus size={16} /> New event</button>
              </div>
            )}
            {listDays.map((d) => (
              <section key={d} className="cal-list-day">
                <h2 className={d === today ? 'today' : ''}>
                  <span>{formatDay(d, { weekday: 'short' })}</span> {formatDay(d, { day: 'numeric', month: 'long' })}
                  {d === today && <em>Today</em>}
                </h2>
                {byDay.get(d)!.map((e) => {
                  const K = kindOf(e.kind)
                  return (
                    <button
                      key={e.id}
                      className={`cal-row k-${e.kind} ${e.source ? 'ext' : ''}`}
                      style={e.source ? ({ '--k': e.source.color } as CSSProperties) : undefined}
                      onClick={() => open(e)}
                    >
                      <span className="cal-row-time">
                        {e.allDay ? 'All day' : `${formatTime(new Date(e.starts), zone)} – ${formatTime(new Date(e.ends), zone)}`}
                      </span>
                      <span className="cal-row-main">
                        <strong>{e.title}</strong>
                        <span className="cal-row-meta">
                          {e.source ? <><span className="cal-dot" /> {e.source.name}</> : <><K.icon size={13} /> {K.label}</>}
                          {e.location && <><MapPin size={13} /> {e.location}</>}
                          {e.projectTitle !== undefined && e.projectId && <> · {e.projectTitle || e.projectId}</>}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </section>
            ))}
          </div>
        )}
      </main>

      {draft && (
        <EventDialog
          draft={draft}
          zone={zone}
          known={known}
          onClose={() => setDraft(null)}
          onSaved={() => (setDraft(null), reload())}
        />
      )}
      {syncOpen && <SyncDialog sources={sources} errors={sourceErrors} onSources={loadSources} onClose={() => setSyncOpen(false)} />}
      {viewing && (
        <ExternalDialog
          event={viewing}
          zone={zone}
          onClose={() => setViewing(null)}
          onLeave={viewing.mine === false && !viewing.source ? async () => (await leaveEvent(viewing.id), setViewing(null), reload()) : undefined}
        />
      )}
    </div>
  )
}

/** Create or edit an event. Times are typed in the page's timezone. */
function EventDialog({ draft, zone, known, onClose, onSaved }: { draft: Draft; zone: string; known: string[]; onClose: () => void; onSaved: () => void }) {
  const e = draft.event
  const [title, setTitle] = useState(e.title)
  const [kind, setKind] = useState<EventKind>(e.kind)
  const [allDay, setAllDay] = useState(e.allDay)
  const [startDay, setStartDay] = useState(e.allDay ? e.starts.slice(0, 10) : dayKey(new Date(e.starts), zone))
  const [endDay, setEndDay] = useState(e.allDay ? e.ends.slice(0, 10) : dayKey(new Date(e.ends), zone))
  const [startTime, setStartTime] = useState(e.allDay ? '10:00' : clock(new Date(e.starts), zone))
  const [endTime, setEndTime] = useState(e.allDay ? '11:00' : clock(new Date(e.ends), zone))
  const [location, setLocation] = useState(e.location)
  const [notes, setNotes] = useState(e.notes)
  const [projectId, setProjectId] = useState(e.projectId ?? '')
  const [guests, setGuests] = useState<string[]>(e.guests ?? [])
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    listMyProjects().then(setProjects, () => {})
  }, [])
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const build = (): EventInput | string => {
    if (!title.trim()) return 'Give the event a name'
    if (allDay) {
      if (endDay < startDay) return 'The end date is before the start'
      return { title: title.trim(), kind, allDay, starts: `${startDay}T00:00:00Z`, ends: `${endDay}T00:00:00Z`, timezone: zone, location: location.trim(), notes: notes.trim(), projectId: projectId || null, guests }
    }
    const starts = zonedToDate(startDay, startTime, zone)
    const ends = zonedToDate(endDay, endTime, zone)
    if (ends < starts) return 'The end is before the start'
    return { title: title.trim(), kind, allDay, starts: starts.toISOString(), ends: ends.toISOString(), timezone: zone, location: location.trim(), notes: notes.trim(), projectId: projectId || null, guests }
  }

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    const input = build()
    if (typeof input === 'string') return setError(input)
    setBusy(true)
    setError('')
    try {
      await saveEvent(draft.id, input)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!draft.id || !confirm(`Delete “${e.title}”?`)) return
    setBusy(true)
    try {
      await deleteEvent(draft.id)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  // Keep the end after the start when the start moves.
  const changeStartDay = (d: string) => {
    setStartDay(d)
    if (endDay < d) setEndDay(d)
  }
  const changeStartTime = (t: string) => {
    const shift = minutes(t) - minutes(startTime)
    setStartTime(t)
    if (startDay === endDay) setEndTime(fromMinutes(Math.min(23 * 60 + 59, Math.max(minutes(t), minutes(endTime) + shift))))
  }

  const saved = build()
  return (
    <div className="overlay" onMouseDown={(ev) => ev.target === ev.currentTarget && !busy && onClose()}>
      <form className="dialog cal-dialog" onSubmit={submit}>
        <header className="dialog-head">
          <div>
            <p className="mono-label">{draft.id ? 'Edit event' : 'New event'} · {zoneLabel(zone)}</p>
            <h2>{draft.id ? e.title : 'What’s happening?'}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close"><Close /></button>
        </header>

        <label className="field">
          <span className="field-label">Name</span>
          <input value={title} onChange={(ev) => setTitle(ev.target.value)} placeholder="Shoot day 1: rooftop scene" maxLength={200} autoFocus={!draft.id} />
        </label>

        <div className="cal-kinds" role="radiogroup" aria-label="Kind">
          {KINDS.map((k) => (
            <button type="button" key={k.id} role="radio" aria-checked={kind === k.id} className={`chip k-${k.id} ${kind === k.id ? 'on' : ''}`} onClick={() => setKind(k.id)}>
              <k.icon size={14} /> {k.label}
            </button>
          ))}
        </div>

        <label className="cal-switch">
          <input type="checkbox" checked={allDay} onChange={(ev) => setAllDay(ev.target.checked)} /> All day
        </label>

        <div className="cal-when">
          <label className="field">
            <span className="field-label">Starts</span>
            <span className="cal-pair">
              <input type="date" value={startDay} onChange={(ev) => ev.target.value && changeStartDay(ev.target.value)} required />
              {!allDay && <input type="time" value={startTime} onChange={(ev) => ev.target.value && changeStartTime(ev.target.value)} required />}
            </span>
          </label>
          <label className="field">
            <span className="field-label">Ends</span>
            <span className="cal-pair">
              <input type="date" value={endDay} min={startDay} onChange={(ev) => ev.target.value && setEndDay(ev.target.value)} required />
              {!allDay && <input type="time" value={endTime} onChange={(ev) => ev.target.value && setEndTime(ev.target.value)} required />}
            </span>
          </label>
        </div>

        <label className="field">
          <span className="field-label">Where</span>
          <input value={location} onChange={(ev) => setLocation(ev.target.value)} placeholder="Location or call link" maxLength={300} />
        </label>

        <div className="field">
          <span className="field-label">Guests</span>
          <GuestPicker guests={guests} setGuests={setGuests} known={known} />
          {guests.length > 0 && <span className="muted cal-fine">It shows on their Manuscript calendar too.</span>}
        </div>

        <label className="field">
          <span className="field-label">Project</span>
          <select value={projectId} onChange={(ev) => setProjectId(ev.target.value)}>
            <option value="">None</option>
            {projectId && !projects.some((p) => p.id === projectId) && <option value={projectId}>{e.projectTitle || projectId}</option>}
            {projects.map((p) => <option key={p.id} value={p.id}>{p.title || p.id}</option>)}
          </select>
        </label>

        <label className="field">
          <span className="field-label">Notes</span>
          <textarea value={notes} onChange={(ev) => setNotes(ev.target.value)} rows={3} placeholder="Call sheet, cast, kit, pages to cover…" maxLength={5000} />
        </label>

        {error && <p className="cal-error">{error}</p>}

        <footer className="dialog-foot cal-foot">
          {draft.id && <button type="button" className="btn danger-text" onClick={remove} disabled={busy}>Delete</button>}
          {typeof saved !== 'string' && (
            <span className="cal-export">
              <a className="icon-btn" href={googleLink(saved)} target="_blank" rel="noreferrer" title="Add this event to Google Calendar" aria-label="Add to Google Calendar"><GoogleMark /></a>
              <button type="button" className="icon-btn" onClick={() => downloadIcs(saved)} title="Download for Apple Calendar or Outlook (.ics)" aria-label="Download .ics"><Download size={17} /></button>
            </span>
          )}
          <span className="cal-foot-gap" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : draft.id ? 'Save' : 'Add event'}</button>
        </footer>
      </form>
    </div>
  )
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
const fromMinutes = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

const icsStamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
const icsDay = (day: string, plus = 0) => addDays(day, plus).replace(/-/g, '')

function googleLink(e: EventInput) {
  const dates = e.allDay ? `${icsDay(e.starts.slice(0, 10))}/${icsDay(e.ends.slice(0, 10), 1)}` : `${icsStamp(e.starts)}/${icsStamp(e.ends)}`
  const p = new URLSearchParams({ action: 'TEMPLATE', text: e.title, dates, details: e.notes, location: e.location, ctz: e.timezone })
  return `https://calendar.google.com/calendar/render?${p}`
}

function downloadIcs(e: EventInput) {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n')
  const when = e.allDay
    ? [`DTSTART;VALUE=DATE:${icsDay(e.starts.slice(0, 10))}`, `DTEND;VALUE=DATE:${icsDay(e.ends.slice(0, 10), 1)}`]
    : [`DTSTART:${icsStamp(e.starts)}`, `DTEND:${icsStamp(e.ends)}`]
  const body = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Manuscript//Calendar//EN', 'BEGIN:VEVENT',
    `UID:${crypto.randomUUID()}@manuscript`, `DTSTAMP:${icsStamp(new Date().toISOString())}`, ...when,
    `SUMMARY:${esc(e.title)}`, e.location && `LOCATION:${esc(e.location)}`, e.notes && `DESCRIPTION:${esc(e.notes)}`,
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean).join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/calendar' }))
  a.download = `${e.title.replace(/[^\w-]+/g, '-').slice(0, 60) || 'event'}.ics`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function GoogleMark() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden>
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z" />
    </svg>
  )
}

/** Subscribe from Apple or Google Calendar with a private link that stays up to date. */
/** An event from another calendar: shown, not edited here. */
function ExternalDialog({ event: e, zone, onClose, onLeave }: { event: Shown; zone: string; onClose: () => void; onLeave?: () => void }) {
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const [a, b] = span(e, zone)
  const when = e.allDay
    ? a === b ? formatDay(a, { dateStyle: 'full' }) : `${formatDay(a, { day: 'numeric', month: 'short' })} – ${formatDay(b, { day: 'numeric', month: 'short', year: 'numeric' })}`
    : `${formatDay(a, { weekday: 'long', day: 'numeric', month: 'long' })}, ${formatTime(new Date(e.starts), zone)} – ${formatTime(new Date(e.ends), zone)}`
  return (
    <div className="overlay" onMouseDown={(ev) => ev.target === ev.currentTarget && onClose()}>
      <div className="dialog cal-dialog cal-ext" style={{ '--k': e.source?.color } as CSSProperties}>
        <header className="dialog-head">
          <div>
            <p className="mono-label">
              {e.source ? <><span className="cal-dot" /> {e.source.name}</> : <><Users size={13} /> From @{e.owner}</>} · read-only
            </p>
            <h2>{e.title}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Close /></button>
        </header>
        <p className="cal-ext-when">{when} <span className="muted">({zoneLabel(zone)})</span></p>
        {e.location && <p className="cal-ext-line"><MapPin size={15} /> {e.location}</p>}
        {e.notes && <p className="cal-ext-notes">{e.notes}</p>}
        {!e.busy && (e.guests?.length ?? 0) > 0 && (
          <p className="cal-ext-line"><Users size={15} /> {[e.owner, ...e.guests!].filter(Boolean).map((u) => `@${u}`).join(', ')}</p>
        )}
        <p className="muted cal-fine">
          {e.busy
            ? `${e.source?.name} is busy then. You only see the details of events you're on.`
            : e.person || !e.source
              ? `@${e.owner} made this event. Only they can change it.`
              : `This event comes from ${e.source.name}. Change it there; it updates here within a few minutes.`}
        </p>
        {onLeave && (
          <footer className="dialog-foot cal-foot">
            <span className="cal-foot-gap" />
            <button className="btn danger-text" onClick={() => confirm('Take this event off your calendar?') && onLeave()}>Leave event</button>
          </footer>
        )}
      </div>
    </div>
  )
}

/** Manage the calendars shown next to yours. */
const LINK_STEPS = [
  {
    name: 'Google Calendar',
    icon: <GoogleMark />,
    steps: [
      'Open calendar.google.com on a computer',
      'Click the gear, then Settings',
      'Pick your calendar under “Settings for my calendars”',
      'Open “Integrate calendar”',
      'Copy “Secret address in iCal format” and paste it above',
    ],
  },
  {
    name: 'Apple Calendar',
    icon: <CalendarDays size={16} />,
    steps: [
      'On iPhone, open Calendar and tap Calendars',
      'Tap ⓘ next to the calendar',
      'Turn on Public Calendar',
      'Tap Share Link, then Copy, and paste it above',
      'On a Mac: right-click the calendar, then Share Calendar, then Public Calendar',
    ],
  },
]

function OtherCalendars({ sources, errors, onSources }: { sources: CalSource[]; errors: Record<string, string>; onSources: () => void }) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [help, setHelp] = useState(false)
  const add = async (ev: FormEvent) => {
    ev.preventDefault()
    if (!url.trim()) return
    setBusy(true)
    setError('')
    try {
      const guess = /google\.com/.test(url) ? 'Google Calendar' : /icloud\.com/.test(url) ? 'Apple Calendar' : 'Calendar'
      await addCalendarSource(name.trim() || guess, url.trim(), SOURCE_COLORS[sources.length % SOURCE_COLORS.length])
      setName('')
      setUrl('')
      onSources()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const remove = async (s: CalSource) => {
    if (!confirm(`Stop showing “${s.name}”? Nothing changes in that calendar.`)) return
    await deleteCalendarSource(s.id).catch(() => {})
    onSources()
  }
  return (
    <section className="cal-sources">
      <h3>Show your other calendars here</h3>
      <p className="muted cal-fine">Paste a calendar’s private link and its events appear next to yours, read-only, in your timezone.</p>
      {sources.length > 0 && (
        <ul className="cal-source-list">
          {sources.map((s) => (
            <li key={s.id} style={{ '--k': s.color } as CSSProperties}>
              <span className="cal-dot" />
              <span className="cal-source-name">
                <strong className="truncate">{s.name}</strong>
                {errors[s.id] && <span className="cal-source-error">{errors[s.id]}</span>}
              </span>
              <button type="button" className="icon-btn" onClick={() => remove(s)} aria-label={`Remove ${s.name}`} title="Stop showing"><Trash2 size={15} /></button>
            </li>
          ))}
        </ul>
      )}
      <form className="cal-source-add" onSubmit={add}>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste a calendar link (https:// or webcal://)" aria-label="Calendar link" />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)" aria-label="Calendar name" maxLength={80} />
        <button className="btn primary" disabled={busy || !url.trim()}>{busy ? 'Adding…' : 'Add'}</button>
      </form>
      {error && <p className="cal-error">{error}</p>}
      <button type="button" className="link-btn cal-fine" onClick={() => setHelp((h) => !h)}>{help ? 'Hide' : 'Where do I find the link?'}</button>
      {help && (
        <div className="cal-help">
          {LINK_STEPS.map((g) => (
            <details key={g.name} className="cal-help-item">
              <summary>{g.icon} <strong>{g.name}</strong><ChevronDown size={16} className="cal-help-chev" /></summary>
              <ol className="cal-steps">
                {g.steps.map((step, i) => <li key={i}>{step}</li>)}
              </ol>
            </details>
          ))}
          <p className="muted cal-fine">Anyone with these links can see those events, so only paste them here.</p>
        </div>
      )}
    </section>
  )
}

function SyncDialog({ sources, errors, onSources, onClose }: { sources: CalSource[]; errors: Record<string, string>; onSources: () => void; onClose: () => void }) {
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    calendarFeedToken().then(setToken, (e) => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const url = token ? calendarFeedUrl(token) : ''
  const webcal = url.replace(/^https?:/, 'webcal:')
  const copy = async () => {
    const ok = await (navigator.clipboard?.writeText(url).then(() => true, () => false) ?? Promise.resolve(false))
    if (ok) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }
  const reset = async () => {
    if (!confirm('Make a new link? Calendars subscribed with the old one will stop updating.')) return
    setToken(await calendarFeedToken(true))
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog cal-sync">
        <header className="dialog-head">
          <div>
            <p className="mono-label"><RefreshCw size={13} /> Sync</p>
            <h2>Sync calendars</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Close /></button>
        </header>
        <p className="muted">Subscribe once and your Manuscript events show up in Apple or Google Calendar, in your own timezone, and keep updating. Changes are made here.</p>
        {error && <p className="cal-error">{error}</p>}
        <div className="cal-sync-actions">
          <a className={`btn cal-sync-btn ${token ? '' : 'disabled'}`} href={webcal || undefined}>
            <CalendarDays size={18} /> Apple Calendar
          </a>
          <a className={`btn cal-sync-btn ${token ? '' : 'disabled'}`} href={token ? `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}` : undefined} target="_blank" rel="noreferrer">
            <GoogleMark /> Google Calendar
          </a>
        </div>
        <label className="field">
          <span className="field-label">Or copy your private link (Outlook, other apps)</span>
          <span className="cal-link">
            <input readOnly value={url} placeholder="Making your link…" onFocus={(e) => e.target.select()} />
            <button type="button" className="btn" onClick={copy} disabled={!url}>{copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'Copied' : 'Copy'}</button>
          </span>
        </label>
        <p className="muted cal-fine">Google refreshes subscribed calendars every few hours, Apple about every hour. Anyone with this link can see your events. <button type="button" className="link-btn" onClick={reset} disabled={!token}>Make a new link</button></p>
        <OtherCalendars sources={sources} errors={errors} onSources={onSources} />
      </div>
    </div>
  )
}
