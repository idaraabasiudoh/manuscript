// Dates and times in a chosen IANA timezone (e.g. "Africa/Lagos"), using only the browser's Intl.
// A "day key" is a calendar date string "YYYY-MM-DD"; a "clock" is "HH:MM".

export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

export function allZones(): string[] {
  const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf
  const list = fn ? fn('timeZone') : []
  const mine = browserZone()
  return list.includes(mine) ? list : [mine, ...list]
}

const partsCache = new Map<string, Intl.DateTimeFormat>()
function parts(date: Date, zone: string) {
  let f = partsCache.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    partsCache.set(zone, f)
  }
  const p: Record<string, string> = {}
  for (const x of f.formatToParts(date)) p[x.type] = x.value
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute, s: +p.second }
}

const pad = (n: number) => String(n).padStart(2, '0')

/** The date in `zone` at that instant. */
export const dayKey = (date: Date, zone: string) => {
  const p = parts(date, zone)
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`
}
/** The time of day in `zone` at that instant. */
export const clock = (date: Date, zone: string) => {
  const p = parts(date, zone)
  return `${pad(p.h)}:${pad(p.min)}`
}

/** The instant when the wall clock in `zone` reads `day` `time`. */
export function zonedToDate(day: string, time: string, zone: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  const [h, min] = time.split(':').map(Number)
  const want = Date.UTC(y, m - 1, d, h, min)
  // Guess, then correct by the zone's offset at the guess (twice, for DST edges).
  let t = want
  for (let i = 0; i < 3; i++) {
    const p = parts(new Date(t), zone)
    const seen = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s)
    t += want - seen
  }
  return new Date(t)
}

/** Day keys from calendar arithmetic (no timezone involved). */
export const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay()
export const monthOf = (day: string) => day.slice(0, 7)

/** The 6-week grid (Monday first) that shows a month. */
export function monthGrid(month: string): string[] {
  const first = `${month}-01`
  const start = addDays(first, -((weekday(first) + 6) % 7))
  return Array.from({ length: 42 }, (_, i) => addDays(start, i))
}

export const formatDay = (day: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', ...opts })

export function formatTime(date: Date, zone: string) {
  return date.toLocaleTimeString(undefined, { timeZone: zone, hour: 'numeric', minute: '2-digit' })
}

/** Short label like "GMT+1" for a zone right now. */
export function zoneLabel(zone: string, at = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at)
  return p.find((x) => x.type === 'timeZoneName')?.value ?? zone
}
