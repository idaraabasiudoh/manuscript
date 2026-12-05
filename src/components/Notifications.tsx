import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell, CalendarPlus } from 'lucide-react'
import { listNotifications, markNotificationsRead, type Notice } from '../lib/supabase'
import { allZones, browserZone, dayKey, formatDay, formatTime } from '../lib/time'
import { load } from '../lib/util'

/** The timezone picked on the Calendar page, so times match it. */
const calZone = () => {
  const z = load<string>('calendar:zone', '')
  return z && allZones().includes(z) ? z : browserZone()
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  if (m < 60 * 24) return `${Math.round(m / 60)}h ago`
  return formatDay(dayKey(new Date(iso), browserZone()), { day: 'numeric', month: 'short' })
}

/** The bell: what's new for you (for now, events you were added to). Checks every minute and when you come back to the tab. */
export function NotificationBell() {
  const [list, setList] = useState<Notice[]>([])
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()

  const load = useCallback(() => {
    listNotifications().then(setList, () => {})
  }, [])
  useEffect(() => {
    load()
    const t = setInterval(load, 60_000)
    const onFocus = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onFocus)
    window.addEventListener('focus', onFocus)
    return () => (clearInterval(t), document.removeEventListener('visibilitychange', onFocus), window.removeEventListener('focus', onFocus))
  }, [load])
  useEffect(() => {
    if (!open) return
    const off = (ev: MouseEvent) => box.current && !box.current.contains(ev.target as Node) && setOpen(false)
    const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', off)
    window.addEventListener('keydown', esc)
    return () => (document.removeEventListener('mousedown', off), window.removeEventListener('keydown', esc))
  }, [open])

  const unread = list.filter((n) => !n.read).length
  const toggle = () => {
    setOpen((o) => !o)
    if (!open && unread) markNotificationsRead().then(() => setTimeout(load, 4000), () => {})
  }
  const go = (n: Notice) => {
    setOpen(false)
    if (n.event) navigate(`/calendar?event=${n.event.id}&at=${encodeURIComponent(n.event.starts)}`)
  }

  return (
    <div className="notif" ref={box}>
      <button className="icon-btn notif-btn" onClick={toggle} title="Notifications" aria-label={unread ? `${unread} new notifications` : 'Notifications'} aria-expanded={open}>
        <Bell size={18} strokeWidth={1.8} />
        {unread > 0 && <span className="notif-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notif-menu" role="menu">
          <p className="notif-head">Notifications</p>
          {list.length === 0 && <p className="muted notif-empty">Nothing yet. When someone adds you to an event, it shows up here.</p>}
          {list.map((n) => (
            <button key={n.id} className={`notif-item ${n.read ? '' : 'new'}`} onClick={() => go(n)}>
              <span className="notif-icon"><CalendarPlus size={16} /></span>
              <span className="notif-text">
                <span><strong>@{n.actor ?? 'someone'}</strong> added you to <strong>{n.event?.title}</strong></span>
                {n.event && (
                  <span className="muted">
                    {n.event.allDay
                      ? formatDay(n.event.starts.slice(0, 10), { weekday: 'short', day: 'numeric', month: 'short' })
                      : `${formatDay(dayKey(new Date(n.event.starts), calZone()), { weekday: 'short', day: 'numeric', month: 'short' })}, ${formatTime(new Date(n.event.starts), calZone())}`}
                    {' · '}{ago(n.created)}
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
