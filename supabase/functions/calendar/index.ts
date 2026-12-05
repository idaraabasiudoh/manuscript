// A person's calendar as an iCalendar (.ics) feed, for subscribing from Apple Calendar, Google Calendar or Outlook.
// GET /functions/v1/calendar?token=<private feed token>   (also served at <site>/calendar/feed/<token>.ics)
// The token is the only key: anyone with the link can read the feed, so the app lets people make a new one.
// Times go out in UTC; calendar apps show them in each person's own timezone. All-day events keep their dates.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
})
const SITE = Deno.env.get('SITE_URL') ?? 'https://manuscript-sand.vercel.app'

type Row = {
  id: string; title: string; kind: string; starts: string; ends: string; all_day: boolean
  location: string; notes: string; project_id: string | null; created: string; updated: string
}

const KIND: Record<string, string> = { script: 'Script', shoot: 'Shoot', meeting: 'Meeting', deadline: 'Deadline', other: '' }

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
const day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '')

/** Lines longer than 75 characters continue on the next line, indented by a space (RFC 5545). */
function fold(line: string) {
  const out: string[] = []
  let rest = line
  while (rest.length > 74) {
    out.push(rest.slice(0, 74))
    rest = ' ' + rest.slice(74)
  }
  out.push(rest)
  return out.join('\r\n')
}

function event(e: Row) {
  const lines = ['BEGIN:VEVENT', `UID:${e.id}@manuscript`, `DTSTAMP:${stamp(e.updated)}`, `CREATED:${stamp(e.created)}`, `LAST-MODIFIED:${stamp(e.updated)}`]
  if (e.all_day) {
    const end = new Date(e.ends)
    end.setUTCDate(end.getUTCDate() + 1)
    lines.push(`DTSTART;VALUE=DATE:${day(new Date(e.starts))}`, `DTEND;VALUE=DATE:${day(end)}`)
  } else {
    lines.push(`DTSTART:${stamp(e.starts)}`, `DTEND:${stamp(e.ends)}`)
  }
  lines.push(`SUMMARY:${esc(e.title)}`)
  if (KIND[e.kind]) lines.push(`CATEGORIES:${KIND[e.kind]}`)
  if (e.location) lines.push(`LOCATION:${esc(e.location)}`)
  const link = e.project_id ? `${SITE}/${e.project_id}` : ''
  const description = [e.notes, link && `Project: ${link}`].filter(Boolean).join('\n\n')
  if (description) lines.push(`DESCRIPTION:${esc(description)}`)
  if (link) lines.push(`URL:${link}`)
  lines.push('END:VEVENT')
  return lines.map(fold).join('\r\n')
}

Deno.serve(async (req) => {
  const url = new URL(req.url)
  const token = (url.searchParams.get('token') ?? '').replace(/\.ics$/, '')
  if (!/^[a-f0-9]{64}$/.test(token)) return new Response('Not found', { status: 404 })

  const { data: feed } = await admin.from('calendar_feeds').select('user_id').eq('token', token).maybeSingle()
  if (!feed) return new Response('Not found', { status: 404 })

  // A window wide enough for planning without sending years of history.
  const from = new Date(Date.now() - 180 * 864e5).toISOString()
  const to = new Date(Date.now() + 3 * 365 * 864e5).toISOString()
  // Your events and the ones other people added you to.
  const { data: guestOf } = await admin.from('calendar_event_guests').select('event_id').eq('user_id', feed.user_id)
  const ids = (guestOf ?? []).map((g: { event_id: string }) => g.event_id)
  const { data: rows, error } = await admin
    .from('calendar_events')
    .select('id, title, kind, starts, ends, all_day, location, notes, project_id, created, updated')
    .or(ids.length ? `owner.eq.${feed.user_id},id.in.(${ids.join(',')})` : `owner.eq.${feed.user_id}`)
    .gte('ends', from)
    .lt('starts', to)
    .order('starts')
  if (error) {
    console.error(error)
    return new Response('Unavailable', { status: 503 })
  }

  const body = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Manuscript//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Manuscript',
    'X-WR-CALDESC:Scripts\\, shoots and plans from Manuscript',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    ...((rows ?? []) as Row[]).map(event),
    'END:VCALENDAR',
  ].join('\r\n') + '\r\n'

  return new Response(body, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="manuscript.ics"',
      'Cache-Control': 'private, max-age=300',
    },
  })
})
