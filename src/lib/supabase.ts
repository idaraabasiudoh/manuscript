import { createClient } from '@supabase/supabase-js'
import type { Branch, BranchScript } from './branches'

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '')
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY ?? ''
export const isConfigured = Boolean(SUPABASE_URL && SUPABASE_KEY)

export const BUCKET = 'project-files'
export const MAX_UPLOAD = 50 * 1024 * 1024

/** Some in-app browsers block or wipe localStorage; keep the session in memory there instead of crashing. */
const memory = new Map<string, string>()
const safeStorage = {
  getItem: (k: string) => { try { return localStorage.getItem(k) ?? memory.get(k) ?? null } catch { return memory.get(k) ?? null } },
  setItem: (k: string, v: string) => { memory.set(k, v); try { localStorage.setItem(k, v) } catch { /* memory only */ } },
  removeItem: (k: string) => { memory.delete(k); try { localStorage.removeItem(k) } catch { /* memory only */ } },
}

export const supabase = createClient(SUPABASE_URL || 'http://localhost', SUPABASE_KEY || 'missing', {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'manuscript-auth', detectSessionInUrl: false, storage: safeStorage },
})

/** Bearer token for our own fetches: the signed-in user's access token, or the public key for visitors. */
async function bearer() {
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? SUPABASE_KEY
}

// ---- Types --------------------------------------------------------------------

export type LiteratureKind = 'poetry' | 'drama' | 'prose'
export type TextKind = 'text' | LiteratureKind
export type BlockKind = TextKind | 'file' | 'link' | 'resources'

export type FileData = { path: string; name: string; mime: string; size: number; duration?: number; peaks?: number[]; voice?: boolean }
/** Length and waveform of a voice note placed inline in text, keyed by its Storage path. */
export type VoiceMeta = { duration?: number; peaks?: number[] }
export type LinkData = { url: string; title?: string; description?: string; image?: string; site?: string }
export type ResourceItem = { id: string; title: string; url: string; note: string }
export type ResourcesData = { items: ResourceItem[] }
export type TextData = { template?: string; voices?: Record<string, VoiceMeta> }

export type Block = {
  id: string
  kind: BlockKind
  title: string
  body: string
  data: Partial<FileData & LinkData & ResourcesData & TextData> & { script?: unknown; originalText?: string }
  position: number
  created: string
  updated: string
}

export type Role = 'owner' | 'editor' | 'viewer'
export type Access = 'restricted' | 'view' | 'edit'

export type Project = {
  id: string
  title: string
  created: string
  updated: string
  access: Access
  ownerName: string | null
  /** False for projects made before accounts existed (open to everyone until claimed). */
  claimed: boolean
  role: Role
  blocks: Block[]
}

/** What opening a project URL can lead to. */
export type OpenResult =
  | ({ status: 'ok'; isNew: boolean } & Project)
  | { status: 'denied'; signedIn: boolean }
  | { status: 'sign-in-to-create' }
  | { status: 'reserved' }

export type Profile = { id: string; username: string | null; email: string }

export type ProjectSummary = {
  id: string
  title: string
  updated: string
  access: Access
  role: Role
  /** owned, shared with you by name or email, or opened through a link */
  source: 'owned' | 'shared' | 'opened'
  ownerName: string | null
  opened: string | null
  blocks: number
}

export type Member = { userId: string; username: string | null; email: string; role: Exclude<Role, 'owner'> }
export type Sharing = { access: Access; owner: { username: string | null; email: string }; members: Member[] }

export type BlockPatch = Partial<Pick<Block, 'title' | 'body' | 'data' | 'position'>>

export const isTextKind = (k: BlockKind): k is TextKind => k === 'text' || k === 'poetry' || k === 'drama' || k === 'prose'

// ---- RPCs ---------------------------------------------------------------------

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}

export const openProject = (id: string) => rpc<OpenResult>('open_project', { p_id: id })
export const getProject = (id: string) =>
  rpc<({ status: 'ok' } & Project) | { status: 'denied'; signedIn: boolean } | null>('get_project', { p_id: id })
export const renameProject = (id: string, title: string) => rpc<void>('rename_project', { p_id: id, p_title: title })

export const addBlock = (project: string, b: Pick<Block, 'kind' | 'title' | 'body' | 'data' | 'position'>) =>
  rpc<Block>('add_block', {
    p_project: project,
    p_kind: b.kind,
    p_title: b.title,
    p_body: b.body,
    p_data: b.data,
    p_position: b.position,
  })

export const updateBlock = (id: string, patch: BlockPatch) => rpc<Block>('update_block', { p_id: id, p_patch: patch })

// ---- Accounts & sharing --------------------------------------------------------

export const getMyProfile = () => rpc<Profile | null>('get_my_profile', {})
export const setUsername = (username: string) => rpc<Profile>('set_username', { p_username: username })
export const listMyProjects = () => rpc<ProjectSummary[]>('list_my_projects', {})

export const getSharing = (id: string) => rpc<Sharing>('get_sharing', { p_id: id })
export const setProjectAccess = (id: string, access: Access) => rpc<void>('set_project_access', { p_id: id, p_access: access })
export const shareProject = (id: string, identifier: string, role: Member['role']) =>
  rpc<Member>('share_project', { p_id: id, p_identifier: identifier, p_role: role })
export const setMemberRole = (id: string, userId: string, role: Member['role']) =>
  rpc<void>('set_member_role', { p_id: id, p_user: userId, p_role: role })
export const removeMember = (id: string, userId: string) => rpc<void>('remove_member', { p_id: id, p_user: userId })

/** Email + password sign-up: the account is created ready to use, then we sign in. */
export async function signUp(email: string, password: string) {
  await invoke('signup', { email, password })
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) throw new Error(error.message)
}

export async function signIn(email: string, password: string) {
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
  if (error) throw new Error(/invalid/i.test(error.message) ? 'Wrong email or password' : error.message)
}

export const signOut = () => supabase.auth.signOut()

// ---- Edge functions -----------------------------------------------------------

async function invoke<T>(name: string, body: unknown): Promise<T> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${await bearer()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `${name} failed (${res.status})`)
  return data as T
}

/** File blocks and text with inline voice notes own Storage objects, so they're removed server-side; others go through the RPC. */
export async function deleteBlock(block: Block) {
  if (block.kind === 'file' || Object.keys(block.data.voices ?? {}).length) await invoke('delete', { block: block.id })
  else await rpc<void>('delete_block', { p_id: block.id })
}

export const deleteProject = (id: string) => invoke<{ files: number }>('delete', { project: id })

export const unfurl = (url: string) => invoke<LinkData>('unfurl', { url })

/** One change Manu AI proposes. Applied by the browser only after the writer accepts it. */
export type ChatOp = {
  action: 'create' | 'update' | 'branch' | 'edit_branch' | 'comment' | 'resolve'
  /** edit_branch / comment: the branch (and its name, for the preview) */
  branch_id?: string
  branch_name?: string
  /** comment */
  quote?: string
  note?: string
  /** resolve: the comments and a short excerpt of each, for the preview */
  comment_ids?: string[]
  notes?: string[]
  kind: BlockKind
  /** branch: the version's name and where it starts (drama element id, or paragraph number from 1) */
  name?: string
  from?: string
  block_id?: string
  after?: string
  title?: string
  body?: string
  script?: unknown
  items?: { title?: string; url?: string; note?: string }[]
}
export type Proposal = { ops: ChatOp[]; status: 'pending' | 'applied' | 'declined'; error?: string }

export type ChatQuestion = { question: string; options: string[]; allowOther: boolean; answer?: string }

/** A picture, video or audio clip sent to Manu AI in the chat (kept in the project's storage). */
export type ChatAttachment = { path: string; name: string; mime: string; size: number; width?: number; height?: number }

export type ChatMessage = { role: 'user' | 'assistant'; content: string; proposal?: Proposal; question?: ChatQuestion; steps?: string[]; skill?: string; attachments?: ChatAttachment[] }

export type ChatProgress = { text: string; steps: string[] }

function describeOp(o: ChatOp) {
  switch (o.action) {
    case 'branch': return `branch “${o.name}” of “${o.title ?? ''}”`
    case 'edit_branch': return `edit branch “${o.branch_name}” of “${o.title ?? ''}”`
    case 'comment': return `comment on “${o.title ?? ''}”${o.quote ? ` at “${o.quote.slice(0, 40)}”` : ''}`
    case 'resolve': return `resolve ${o.comment_ids?.length ?? 0} comment(s) on “${o.title ?? ''}”`
    default: return `${o.action} ${o.kind} “${o.title ?? ''}”`
  }
}

/** What the model is told about a past message: its text plus what became of any proposed change. */
function forModel(m: ChatMessage) {
  if (m.question) return `${m.content}\n\n[Asked the writer: ${m.question.question} Options: ${m.question.options.join(' / ')}]`.trim()
  if (!m.proposal) return m.content
  const what = m.proposal.ops.map(describeOp).join('; ')
  const outcome = { applied: 'The writer accepted and it was applied', declined: 'The writer declined it', pending: 'The writer hasn’t answered yet' }[m.proposal.status]
  return `${m.content}\n\n[Proposed change: ${what}. ${outcome}.]`.trim()
}

/** The Manu AI function. A local build can point at a test copy (VITE_CHAT_FUNCTION) without touching the live one. */
const CHAT_FUNCTION = import.meta.env.VITE_CHAT_FUNCTION || 'chat'

/** Runs one agent turn. `onProgress` receives the reply so far and the tool steps taken. */
export async function chat(
  project: string,
  messages: ChatMessage[],
  focus: string | undefined,
  onProgress: (p: ChatProgress) => void,
  signal?: AbortSignal,
  skill?: string,
  branch?: string,
  comment?: string,
): Promise<{ text: string; steps: string[]; ops?: ChatOp[]; question?: ChatQuestion; error?: string }> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${CHAT_FUNCTION}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${await bearer()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, messages: messages.map((m) => ({ role: m.role, content: forModel(m), attachments: m.attachments?.map(({ path, name, mime }) => ({ path, name, mime })) })), focus, skill, branch, comment }),
    signal,
  })
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.error ?? `Assistant unavailable (${res.status})`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let buffer = ''
  let ops: ChatOp[] | undefined
  let error: string | undefined
  let question: ChatQuestion | undefined
  const steps: string[] = []
  const handle = (line: string) => {
    if (!line.trim()) return
    let e
    try {
      e = JSON.parse(line)
    } catch {
      return
    }
    if (e.type === 'text') text += e.text
    else if (e.type === 'step') steps.push(e.label)
    else if (e.type === 'proposal') ops = e.ops
    else if (e.type === 'question') question = { question: e.question, options: e.options, allowOther: e.allowOther !== false }
    else if (e.type === 'error') error = e.message
    onProgress({ text, steps: [...steps] })
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    lines.forEach(handle)
  }
  handle(buffer)
  return { text, steps, ops, question, error }
}

// ---- Storage ------------------------------------------------------------------

export function publicUrl(path: string) {
  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`
}

export function downloadUrl(path: string, name: string) {
  return `${publicUrl(path)}?download=${encodeURIComponent(name)}`
}

const ACCEPTED: Record<string, string> = {
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  webm: 'audio/webm',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}
/** Extra formats for pictures and videos (Moodboard and chat attachments), including what phones record. */
const MEDIA: Record<string, string> = {
  mov: 'video/quicktime',
  qt: 'video/quicktime',
  heic: 'image/heic',
  heif: 'image/heif',
}
export const ACCEPT_ATTR = '.pdf,.mp4,.m4v,.mp3,.m4a,.wav,.ogg,.oga,.webm,.png,.jpg,.jpeg,.gif,.webp,application/pdf,video/mp4,audio/*,image/*'

export const MEDIA_ACCEPT = 'image/*,video/*,.heic,.heif,.mov'
export const CHAT_ACCEPT = `${MEDIA_ACCEPT},audio/*,.mp3,.m4a,.wav,.ogg,.oga`

/** The stored type of a picture, video or audio file, or null if it isn't one we take. */
export function mediaMime(file: File, audio = false): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  const type = file.type.split(';')[0]
  if (ext === 'webm' || type === 'video/webm') return type.startsWith('audio/') ? (audio ? 'audio/webm' : null) : 'video/webm'
  const mime = MEDIA[ext] ?? (type === 'video/quicktime' ? type : null) ?? mimeFor(file)
  if (!mime) return null
  if (mime.startsWith('image/') || mime.startsWith('video/')) return mime
  return audio && mime.startsWith('audio/') ? mime : null
}

export function mimeFor(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  // WebM can hold video too; only audio WebM (voice notes) is accepted.
  if (ext === 'webm' && file.type.startsWith('video/')) return null
  const fromExt = ACCEPTED[ext]
  if (fromExt) return fromExt
  const type = file.type.split(';')[0]
  if (type === 'audio/mp3') return 'audio/mpeg'
  if (type === 'audio/x-m4a') return 'audio/mp4'
  if (type === 'audio/x-wav' || type === 'audio/wave') return 'audio/wav'
  return Object.values(ACCEPTED).includes(type) ? type : null
}

/** Uploads with XHR so we get progress events (supabase-js doesn't expose them). */
export async function uploadFile(project: string, file: File, onProgress: (fraction: number) => void, mimeOverride?: string): Promise<FileData> {
  const token = await bearer()
  return uploadWithToken(project, file, token, onProgress, mimeOverride)
}

function uploadWithToken(project: string, file: File, token: string, onProgress: (fraction: number) => void, mimeOverride?: string): Promise<FileData> {
  const mime = mimeOverride ?? mimeFor(file)
  if (!mime) return Promise.reject(new Error('Only PDF, MP4 video, audio (MP3, M4A, WAV, OGG, WebM) and images are supported'))
  if (file.size > MAX_UPLOAD) return Promise.reject(new Error('Files must be 50 MB or smaller'))

  const safe = file.name.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(-80) || 'file'
  const path = `${project}/${crypto.randomUUID()}-${safe}`

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`)
    xhr.setRequestHeader('apikey', SUPABASE_KEY)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('Content-Type', mime)
    xhr.setRequestHeader('x-upsert', 'false')
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve({ path, name: file.name, mime, size: file.size })
      else {
        let msg = `Upload failed (${xhr.status})`
        try {
          msg = JSON.parse(xhr.responseText).message ?? msg
        } catch {
          /* not JSON */
        }
        reject(new Error(msg))
      }
    }
    xhr.onerror = () => reject(new Error('Network error during upload'))
    xhr.send(file)
  })
}

// ---- Comments -----------------------------------------------------------------

export type Comment = {
  id: string
  blockId: string
  /** null for comments on Main */
  branchId: string | null
  /** set on replies: the comment that starts the thread */
  parentId?: string | null
  /** The passage the comment is about; empty for a comment on the whole block. */
  quote: string
  /** Text just before and after the passage when it was selected, to tell repeated copies apart. */
  prefix?: string
  suffix?: string
  line: number | null
  body: string
  resolved: boolean
  created: string
  mine: boolean
  /** written by Manu AI (accepted by a writer) */
  manu?: boolean
  authorName: string
}

export const listComments = (project: string) => rpc<Comment[]>('list_comments', { p_id: project })
export const addComment = (block: string, body: string, quote = '', line: number | null = null) =>
  rpc<Comment>('add_comment', { p_block: block, p_body: body, p_quote: quote, p_line: line })
export type CommentAnchor = { quote: string; line: number | null; prefix?: string; suffix?: string }
/** Adds a comment on Main (branch null) or a branch, anchored to a passage with its surrounding text. */
export const addCommentAt = (block: string, branch: string | null, body: string, a: CommentAnchor, manu = false) =>
  rpc<Comment>('add_comment_at', {
    p_block: block, p_branch: branch, p_body: body, p_quote: a.quote, p_line: a.line, p_prefix: a.prefix ?? '', p_suffix: a.suffix ?? '', p_manu: manu,
  })
/** Usernames that can be @-mentioned in this project's comments (not including you). */
export const listPeople = (project: string) => rpc<{ username: string }[]>('project_people', { p_id: project }).then((r) => r.map((p) => p.username))

export const addReply = (parent: string, body: string, manu = false) => rpc<Comment>('add_reply', { p_parent: parent, p_body: body, p_manu: manu })

/** True when a reply mentions Manu AI with @ ("@Manu", "@manu ai"). */
export const mentionsManu = (text: string) => /(^|[^\w@])@manu\b/i.test(text)

/** Asks Manu AI to answer in a comment thread; resolves to its reply text. */
export async function askManuInThread(project: string, thread: Comment, latest: string) {
  const r = await chat(project, [{ role: 'user', content: latest }], thread.blockId, () => {}, undefined, undefined, thread.branchId ?? undefined, thread.id)
  if (r.error && !r.text.trim()) throw new Error(r.error)
  return r.text.trim()
}

export const resolveComment = (id: string, resolved: boolean) => rpc<void>('resolve_comment', { p_id: id, p_resolved: resolved })
export const removeComment = (id: string) => rpc<void>('delete_comment', { p_id: id })

// ---- Branches -----------------------------------------------------------------


export const listBranches = (project: string) => rpc<Branch[]>('list_branches', { p_id: project })
export const createBranch = (block: string, b: { name: string; anchor: string; anchorIndex: number; anchorLabel: string; body: string; script: BranchScript | null }) =>
  rpc<Branch>('create_branch', {
    p_block: block, p_name: b.name, p_anchor: b.anchor, p_anchor_index: b.anchorIndex, p_anchor_label: b.anchorLabel, p_body: b.body, p_script: b.script,
  })
export type BranchPatch = Partial<Pick<Branch, 'name' | 'body' | 'script' | 'anchor' | 'anchorIndex' | 'anchorLabel'>>
export const updateBranch = (id: string, patch: BranchPatch) => rpc<Branch>('update_branch', { p_id: id, p_patch: patch })
export const deleteBranch = (id: string) => rpc<void>('delete_branch', { p_id: id })
export const addBranchComment = (block: string, branch: string | null, body: string, quote = '', line: number | null = null) =>
  rpc<Comment>('add_branch_comment', { p_block: block, p_branch: branch, p_body: body, p_quote: quote, p_line: line })

// ---- Moodboard ----------------------------------------------------------------

/** A reference picture or video on the project's moodboard. */
export type BoardItem = {
  id: string
  path: string
  name: string
  mime: string
  size: number
  width: number | null
  height: number | null
  duration: number | null
  caption: string
  position: number
  created: string
  authorName: string
}

export const listBoard = (project: string) => rpc<BoardItem[]>('list_board', { p_id: project })
export const addBoardItem = (project: string, f: FileData & { width?: number; height?: number; duration?: number }) =>
  rpc<BoardItem>('add_board_item', {
    p_project: project, p_path: f.path, p_name: f.name, p_mime: f.mime, p_size: f.size,
    p_width: f.width ?? null, p_height: f.height ?? null, p_duration: f.duration ?? null,
  })
export const updateBoardItem = (id: string, patch: { caption?: string; position?: number }) =>
  rpc<BoardItem>('update_board_item', { p_id: id, p_caption: patch.caption ?? null, p_position: patch.position ?? null })
export const deleteBoardItem = (id: string) => rpc<void>('delete_board_item', { p_id: id })

// ---- Calendar -----------------------------------------------------------------

export type EventKind = 'script' | 'shoot' | 'meeting' | 'deadline' | 'other'

/** One of your calendar events. All-day events keep their dates in `starts`/`ends` at midnight UTC (ends = last day). */
export type CalEvent = {
  id: string
  title: string
  kind: EventKind
  starts: string
  ends: string
  allDay: boolean
  timezone: string
  location: string
  notes: string
  projectId: string | null
  projectTitle?: string | null
  /** False when you're a guest on someone else's event. */
  mine?: boolean
  /** The owner's username. */
  owner?: string | null
  /** Other Manuscript users on the event, by username. */
  guests?: string[]
  /** Someone else's event you're not on: only the times are known. */
  busy?: boolean
  /** Whose calendar it came from, when looking at other people's calendars. */
  person?: string
}
export type EventInput = Omit<CalEvent, 'id' | 'projectTitle' | 'mine' | 'owner' | 'busy' | 'person'>

export const listEvents = (from: Date, to: Date) => rpc<CalEvent[]>('list_events', { p_from: from.toISOString(), p_to: to.toISOString() })
export const saveEvent = (id: string | null, e: EventInput) => rpc<CalEvent>('save_event', { p_id: id, p_event: e })
export const deleteEvent = (id: string) => rpc<void>('delete_event', { p_id: id })
export const leaveEvent = (id: string) => rpc<void>('leave_event', { p_id: id })
/** People you work with (you share a project or an event): whose calendars you can see and who you can add. */
export const calendarPeople = () => rpc<string[]>('calendar_people', {})
export const listPeopleEvents = (usernames: string[], from: Date, to: Date) =>
  rpc<CalEvent[]>('list_people_events', { p_usernames: usernames, p_from: from.toISOString(), p_to: to.toISOString() })
export const calendarFeedToken = (reset = false) => rpc<string>('calendar_feed_token', { p_reset: reset })

/** The subscription link for calendar apps: on the site's own address when deployed, straight to the function locally. */
export function calendarFeedUrl(token: string) {
  const local = /^(localhost|127\.|\[::1\])/.test(window.location.hostname)
  return local ? `${SUPABASE_URL}/functions/v1/calendar?token=${token}` : `${window.location.origin}/calendar/feed/${token}.ics`
}

/** Another calendar (Google, iCloud, any .ics link) shown read-only next to your events. */
export type CalSource = { id: string; name: string; url: string; color: string }
/** An event from another calendar. */
export type ExternalEvent = { id: string; sourceId: string; title: string; starts: string; ends: string; allDay: boolean; location: string; notes: string }

export const listCalendarSources = () => rpc<CalSource[]>('list_calendar_sources', {})
export const addCalendarSource = (name: string, url: string, color: string) => rpc<CalSource>('add_calendar_source', { p_name: name, p_url: url, p_color: color })
export const updateCalendarSource = (id: string, name: string, color: string) => rpc<CalSource>('update_calendar_source', { p_id: id, p_name: name, p_color: color })
export const deleteCalendarSource = (id: string) => rpc<void>('delete_calendar_source', { p_id: id })

/** Events from your other calendars in a range (fetched and expanded on the server). */
export async function listExternalEvents(from: Date, to: Date): Promise<{ events: ExternalEvent[]; errors: { sourceId: string; message: string }[] }> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/calendar-import`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${await bearer()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: from.toISOString(), to: to.toISOString() }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? 'Other calendars couldn’t be loaded')
  return data
}

// ---- Notifications ------------------------------------------------------------

export type Notice = {
  id: string
  kind: 'event_guest'
  created: string
  read: boolean
  actor: string | null
  event: { id: string; title: string; starts: string; allDay: boolean } | null
}
export const listNotifications = () => rpc<Notice[]>('list_notifications', {})
export const markNotificationsRead = () => rpc<void>('mark_notifications_read', {})
/** Usernames matching what was typed (2+ characters), people you work with first. */
export const searchUsers = (q: string) => rpc<string[]>('search_users', { p_query: q })
