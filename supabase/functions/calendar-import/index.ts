// Events from the other calendars a person has linked (Google secret iCal address, iCloud public link, any .ics),
// shown read-only on their Manuscript calendar. Browsers can't fetch those links themselves (no CORS), and the
// links are secrets, so this function fetches them for the signed-in owner only.
// POST { from, to }  (ISO instants)  →  { events: [...], errors: [{ sourceId, message }] }
// Repeating events are expanded within the range; times come back as instants (all-day as dates at 00:00Z).
import { createClient } from 'npm:@supabase/supabase-js@2.45.4'
import { expand, type Out } from './expand.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

type Source = { id: string; url: string }

const MAX_BYTES = 5 * 1024 * 1024
const FRESH = 5 * 60 * 1000
const cache = new Map<string, { at: number; text: string }>()

/** Only public web addresses: no local or private network hosts. */
function safeUrl(raw: string): URL | null {
  let u: URL
  try {
    u = new URL(raw.replace(/^webcals?:/i, 'https:'))
  } catch {
    return null
  }
  if (u.protocol !== 'https:') return null
  const h = u.hostname.toLowerCase()
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^[\d.]+$/.test(h) || h.includes(':')) return null
  return u
}

async function fetchCalendar(raw: string): Promise<string> {
  const hit = cache.get(raw)
  if (hit && Date.now() - hit.at < FRESH) return hit.text
  const url = safeUrl(raw)
  if (!url) throw new Error('That link isn’t a public calendar address')
  const res = await fetch(url, { headers: { Accept: 'text/calendar, */*' }, redirect: 'follow', signal: AbortSignal.timeout(12_000) })
  if (res.status === 404 || res.status === 410) throw new Error('The calendar link doesn’t work any more')
  if (res.status === 401 || res.status === 403) throw new Error('That calendar isn’t shared with this link')
  if (!res.ok) throw new Error(`The calendar couldn’t be reached (${res.status})`)
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.length > MAX_BYTES) throw new Error('That calendar is too large')
  const text = new TextDecoder().decode(buf)
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('That link isn’t a calendar (.ics) address')
  cache.set(raw, { at: Date.now(), text })
  return text
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    const anon = Deno.env.get('SUPABASE_ANON_KEY')!
    const caller = createClient(Deno.env.get('SUPABASE_URL')!, anon, {
      auth: { persistSession: false },
      global: { headers: { Authorization: req.headers.get('Authorization') ?? `Bearer ${anon}` } },
    })
    const { data: auth } = await caller.auth.getUser()
    if (!auth.user) return json({ error: 'Sign in to use your calendar' }, 401)

    const body = await req.json().catch(() => ({}))
    const from = new Date(body.from)
    const to = new Date(body.to)
    if (isNaN(+from) || isNaN(+to) || to <= from || +to - +from > 400 * 864e5) return json({ error: 'Pass { from, to }' }, 400)

    const { data: sources } = await admin.from('calendar_sources').select('id, url').eq('owner', auth.user.id)
    const events: Out[] = []
    const errors: { sourceId: string; message: string }[] = []
    await Promise.all(
      ((sources ?? []) as Source[]).map(async (s) => {
        try {
          events.push(...expand(s.id, await fetchCalendar(s.url), from, to))
        } catch (e) {
          console.error(s.id, e)
          errors.push({ sourceId: s.id, message: e instanceof Error && /link|calendar|reached|large/.test(e.message) ? e.message : 'That calendar couldn’t be read' })
        }
      }),
    )
    events.sort((a, b) => a.starts.localeCompare(b.starts))
    return json({ events, errors })
  } catch (e) {
    console.error(e)
    return json({ error: 'Other calendars couldn’t be loaded' }, 500)
  }
})
