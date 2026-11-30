import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject, type SyntheticEvent } from 'react'
import { ArrowUp, Check, MessageSquare, Sparkles, RotateCcw, Trash2, X } from 'lucide-react'
import type { Comment } from '../lib/supabase'
import { timeAgo } from '../lib/util'

export type CommentDraft = { quote: string; line: number | null; prefix?: string; suffix?: string }
export type Anchor = { quote: string; prefix?: string; suffix?: string }

const CONTEXT = 32

type ThreadProps = {
  comments: Comment[]
  draft: CommentDraft | null
  canComment: boolean
  canResolve: boolean
  isOwner: boolean
  onAdd: (body: string, draft: CommentDraft) => Promise<void>
  onResolve: (c: Comment, resolved: boolean) => Promise<void>
  onDelete: (c: Comment) => Promise<void>
  onClose: () => void
  onClearDraft: () => void
  /** Scrolls to where the comment points and pulses it. */
  onJump: (c: Comment) => void
  /** The block's text, for lining comments up with their passages. */
  body: RefObject<HTMLElement | null>
  onReply: (thread: Comment, body: string) => Promise<void>
  /** Threads where Manu AI is writing a reply. */
  thinking: Set<string>
  canAskManu: boolean
  people: string[]
  /** Phones: show only these comments (the ones on a tapped line); null = all. */
  only?: string[] | null
  onShowAll?: () => void
}

const PHONE = '(max-width: 640px)'
const GAP = 8

function useMedia(query: string) {
  const [wide, setWide] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const mq = window.matchMedia?.(query)
    if (!mq) return
    const on = () => setWide(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [query])
  return wide
}
/** Phones: comments open in a sheet over the page instead of under the block. */
export const usePhone = () => useMedia(PHONE)

/**
 * A block's comments. On wide screens the thread sits in the margin and each comment on a passage
 * lines up with that passage (pushed down only when it would overlap the one above); comments on the
 * whole block, resolved ones and the box for a new block comment sit at the top. On narrow screens
 * it's one list under the block, in reading order.
 */
export function CommentThread({ comments, draft, canComment, canResolve, isOwner, onAdd, onResolve, onDelete, onClose, onClearDraft, onJump, body, onReply, thinking, canAskManu, people, only = null }: ThreadProps) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showResolved, setShowResolved] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const mention = useMentions(text, setText, input, people, canAskManu)
  // The thread always sits beside the text (in the margin on wide screens, in a column inside the
  // block on narrower ones), each comment level with its line.
  const wide = true
  const thread = useRef<HTMLElement>(null)
  const stack = useRef<HTMLDivElement>(null)
  const cards = useRef(new Map<string, HTMLElement>())
  /** Where each passage starts (px from the top of the thread); missing = not found in the text. */
  const [anchors, setAnchors] = useState<Record<string, number>>({})
  const [tops, setTops] = useState<Record<string, number>>({})
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (draft) input.current?.focus({ preventScroll: true })
  }, [draft])

  const phone = usePhone()
  const allOpen = comments.filter((c) => !c.resolved && !c.parentId)
  const open = phone && only ? allOpen.filter((c) => only.includes(c.id)) : allOpen
  const resolved = phone && only ? [] : comments.filter((c) => c.resolved && !c.parentId)
  const repliesOf = (c: Comment) => comments.filter((r) => r.parentId === c.id)
  const draftKey = draft?.quote ? 'draft' : null

  // Re-measure when the text or a card changes size, or the window does.
  useEffect(() => {
    if (!wide) return
    const bump = () => setTick((t) => t + 1)
    const ro = new ResizeObserver(bump)
    if (body.current) ro.observe(body.current)
    if (stack.current) ro.observe(stack.current)
    cards.current.forEach((el) => ro.observe(el))
    window.addEventListener('resize', bump)
    return () => (ro.disconnect(), window.removeEventListener('resize', bump))
  }, [wide, body, comments, draftKey])

  // 1. Find each passage. 2. Lay the cards out from top to bottom without overlaps.
  useLayoutEffect(() => {
    if (!wide || !thread.current || !body.current) return
    const origin = thread.current.getBoundingClientRect().top
    const found: Record<string, number> = {}
    const locate = (key: string, a: Anchor) => {
      const r = a.quote ? findQuote(body.current!, a) : null
      const rect = r?.getClientRects()[0] ?? r?.getBoundingClientRect()
      if (rect) found[key] = rect.top - origin
    }
    for (const c of open) locate(c.id, c)
    if (draft?.quote) locate('draft', draft)
    if (!same(found, anchors)) return setAnchors(found)

    let floor = (stack.current?.offsetHeight ?? 0) + GAP
    const next: Record<string, number> = {}
    for (const [key, y] of Object.entries(found).sort((a, b) => a[1] - b[1])) {
      const top = Math.max(Math.round(y) - 10, floor)
      next[key] = top
      floor = top + (cards.current.get(key)?.offsetHeight ?? 80) + GAP
    }
    if (!same(next, tops)) setTops(next)
  })
  void tick

  const anchored = wide ? open.filter((c) => c.id in anchors) : []
  const loose = open.filter((c) => !anchored.includes(c))
  if (!wide) loose.sort((a, b) => (a.line ?? -1) - (b.line ?? -1))
  const draftInMargin = wide && !!draft?.quote && 'draft' in anchors
  // Narrow screens: the composer for a passage opens just under that line (over the text), not at
  // the bottom of the block where it would be off screen.
  const [popTop, setPopTop] = useState<number | null>(null)
  useLayoutEffect(() => {
    const host = thread.current?.parentElement
    const r = !wide && !phone && draft?.quote && body.current && host ? findQuote(body.current, draft) : null
    const rects = r ? [...r.getClientRects()] : []
    const next = rects.length && host ? Math.round(rects[rects.length - 1].bottom - host.getBoundingClientRect().top + 8) : null
    if (next !== popTop) setPopTop(next)
  })
  const draftPopped = popTop !== null
  // The composer moves into the margin once its passage is found; keep the cursor in it.
  useEffect(() => {
    if (draft) input.current?.focus({ preventScroll: true })
  }, [draftInMargin, draftPopped])
  const height = Math.max(0, ...Object.entries(tops).map(([k, t]) => t + (cards.current.get(k)?.offsetHeight ?? 0)))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!text.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await onAdd(text.trim(), draft ?? { quote: '', line: null })
      setText('')
      onClearDraft()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const place = (key: string) =>
    wide ? { ref: (el: HTMLElement | null) => void (el ? cards.current.set(key, el) : cards.current.delete(key)), style: { top: tops[key] ?? 0, visibility: key in tops ? undefined : ('hidden' as const) } } : {}

  const item = (c: Comment, margin = false) => (
    <li
      key={c.id}
      data-comment-id={c.id}
      {...(margin ? place(c.id) : {})}
      className={`comment jumpable ${c.resolved ? 'resolved' : ''} ${c.manu ? 'by-manu' : ''} ${margin ? 'in-margin' : ''}`}
      role="button"
      tabIndex={0}
      title={c.quote ? 'Show this passage' : 'Show the block'}
      onClick={(e) => !(e.target as HTMLElement).closest('button, textarea, form, .comment-replies') && onJump(c)}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && (e.preventDefault(), onJump(c))}
    >
      <div className="comment-head">
        <strong>{c.authorName}</strong>
        <span className="muted">{timeAgo(c.created)}</span>
        <span className="comment-tools">
          {canResolve && (
            <button className="icon-btn xs" onClick={() => onResolve(c, !c.resolved)} title={c.resolved ? 'Reopen' : 'Resolve'} aria-label={c.resolved ? 'Reopen comment' : 'Resolve comment'}>
              {c.resolved ? <RotateCcw size={13} /> : <Check size={14} />}
            </button>
          )}
          {(c.mine || isOwner) && (
            <button className="icon-btn xs" onClick={() => onDelete(c)} title="Delete" aria-label="Delete comment">
              <Trash2 size={13} />
            </button>
          )}
        </span>
      </div>
      {c.quote && !margin && <blockquote className="comment-quote">{c.quote}</blockquote>}
      <p className="comment-body">{formatComment(c.body, people)}</p>
      {(repliesOf(c).length > 0 || thinking.has(c.id)) && (
        <ul className="comment-replies">
          {repliesOf(c).map((r) => (
            <li key={r.id} className={`comment-reply ${r.manu ? 'by-manu' : ''}`}>
              <div className="comment-head">
                <strong>{r.authorName}</strong>
                <span className="muted">{timeAgo(r.created)}</span>
                {(r.mine || isOwner) && (
                  <span className="comment-tools">
                    <button className="icon-btn xs" onClick={() => onDelete(r)} title="Delete" aria-label="Delete reply">
                      <Trash2 size={12} />
                    </button>
                  </span>
                )}
              </div>
              <p className="comment-body">{formatComment(r.body, people)}</p>
            </li>
          ))}
          {thinking.has(c.id) && (
            <li className="comment-reply by-manu thinking" aria-live="polite">
              <div className="comment-head"><strong>Manu AI</strong></div>
              <p className="comment-body muted">Thinking it through<span className="dots" aria-hidden /></p>
            </li>
          )}
        </ul>
      )}
      {canComment && !c.resolved && <ReplyBox onSend={(text) => onReply(c, text)} canAskManu={canAskManu} people={people} />}
    </li>
  )

  const form = (inMargin: boolean) => (
    <form className={`comment-form ${inMargin ? 'in-margin' : ''}`} onSubmit={submit} {...(inMargin ? place('draft') : {})}>
      {mention.menu}
      {draft?.quote && !inMargin && (
        <div className="comment-quote draft">
          <span>{draft.quote}</span>
          <button type="button" className="icon-btn xs" onClick={onClearDraft} aria-label="Comment on the whole block instead">
            <X size={12} />
          </button>
        </div>
      )}
      <textarea
        ref={input}
        value={text}
        onChange={(e) => setText(e.target.value)}
        {...mention.props}
        onKeyDown={(e) => {
          if (mention.keyDown(e)) return
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e)
          if (e.key === 'Escape' && inMargin) onClearDraft()
        }}
        placeholder={`${draft?.quote ? 'Comment on this passage' : 'Add a comment'}${canAskManu ? ' (@ to mention)' : ''}`}
        rows={2}
      />
      {error && <p className="comment-error">{error}</p>}
      <div className="comment-form-actions">
        {inMargin && (
          <button type="button" className="btn ghost sm" onClick={onClearDraft}>
            Cancel
          </button>
        )}
        <button className="btn primary sm" disabled={!text.trim() || busy}>{busy ? 'Posting…' : 'Comment'}</button>
      </div>
    </form>
  )

  const panel = (
    <aside className={`comment-thread ${wide ? 'aligned' : ''}`} aria-label="Comments" ref={thread} style={wide ? { minHeight: height } : undefined}>
      <div className="comment-stack" ref={stack}>
        <header className="comment-thread-head">
          <MessageSquare size={14} />
          <strong>Comments</strong>
          <button className="icon-btn xs" onClick={onClose} aria-label="Close comments" title="Close">
            <X size={14} />
          </button>
        </header>
        {open.length === 0 && !draft && <p className="comment-empty muted">No comments yet. Select some text in the block to comment on a line.</p>}
        {loose.length > 0 && <ul className="comment-list">{loose.map((c) => item(c))}</ul>}
        {resolved.length > 0 && (
          <>
            <button className="comment-toggle" onClick={() => setShowResolved((s) => !s)}>
              {showResolved ? 'Hide' : 'Show'} {resolved.length} resolved
            </button>
            {showResolved && <ul className="comment-list">{resolved.map((c) => item(c))}</ul>}
          </>
        )}
        {canComment ? !draftInMargin && !draftPopped && !(phone && only) && form(false) : <p className="comment-empty muted">Sign in to comment.</p>}
      </div>
      {draftPopped && canComment && (
        <div className="comment-pop" style={{ top: popTop! }}>
          {form(true)}
        </div>
      )}
      {wide && (
        <ul className="comment-margin">
          {anchored.map((c) => item(c, true))}
          {draftInMargin && canComment && <li key="draft" className="comment-draft-slot">{form(true)}</li>}
        </ul>
      )}
    </aside>
  )
  return panel
}

type Mention = { label: string; insert: string; manu?: boolean }

/** The "@word" being typed just before the cursor, if any. */
function mentionAt(text: string, caret: number) {
  const m = text.slice(0, caret).match(/(^|\s)@([\w.-]*)$/)
  return m ? { start: caret - m[2].length - 1, query: m[2].toLowerCase() } : null
}

/** Comment text with **bold**, *italic*, ++underline++ and ~~strikethrough~~ shown, and @mentions marked as tags. */
export function formatComment(text: string, people: string[]) {
  return text.split(/(\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*?\*|\+\+[^+\n]+\+\+|~~[^~\n]+~~)/).map((part, i) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{withMentions(part.slice(2, -2), people)}</strong>
    if (part.length > 4 && part.startsWith('++') && part.endsWith('++')) return <u key={i}>{withMentions(part.slice(2, -2), people)}</u>
    if (part.length > 4 && part.startsWith('~~') && part.endsWith('~~')) return <s key={i}>{withMentions(part.slice(2, -2), people)}</s>
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) return <em key={i}>{withMentions(part.slice(1, -1), people)}</em>
    return <Fragment key={i}>{withMentions(part, people)}</Fragment>
  })
}

/** Comment text with @mentions marked, so they read as tags. */
function withMentions(text: string, people: string[]) {
  const names = new Set(people.map((p) => p.toLowerCase()))
  return text.split(/((?:^|(?<=\s))@[\w.-]+)/).map((part, i) => {
    const name = part.startsWith('@') ? part.slice(1).toLowerCase() : ''
    if (!name || !(name === 'manu' || names.has(name))) return part
    return (
      <span key={i} className={`mention ${name === 'manu' ? 'manu' : ''}`}>
        {name === 'manu' ? '@Manu AI' : part}
      </span>
    )
  })
}

/**
 * "@" mentions for a comment textarea: typing "@" opens a picker (Manu AI first, then the project's
 * people); arrows move, Enter or Tab picks, Esc closes. Spread `props` on the textarea, call `keyDown`
 * first in its onKeyDown (true = the picker used the key), and render `menu` above it.
 */
function useMentions(text: string, setText: (t: string) => void, ref: RefObject<HTMLTextAreaElement | null>, people: string[], canAskManu: boolean) {
  const [caret, setCaret] = useState(0)
  const [index, setIndex] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const at = mentionAt(text, caret)
  const options: Mention[] =
    at && at.start !== dismissed
      ? [...(canAskManu ? [{ label: 'Manu AI', insert: 'Manu', manu: true } as Mention] : []), ...people.map((p): Mention => ({ label: p, insert: p }))]
          .filter((o) => !at.query || o.label.toLowerCase().startsWith(at.query) || (o.manu && 'manu'.startsWith(at.query)))
          .slice(0, 6)
      : []
  const open = options.length > 0
  useEffect(() => setIndex(0), [at?.query, at?.start])

  const pick = (o: Mention) => {
    if (!at) return
    const before = text.slice(0, at.start)
    const after = text.slice(caret).replace(/^[\w.-]*/, '').replace(/^ /, '')
    const pos = before.length + o.insert.length + 2
    setText(`${before}@${o.insert} ${after}`)
    setCaret(pos)
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(pos, pos)
    })
  }

  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
    else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.metaKey && !e.ctrlKey) pick(options[index] ?? options[0])
    else if (e.key === 'Escape') setDismissed(at?.start ?? null)
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }

  const menu = open && (
    <ul className="mention-menu" role="listbox" aria-label="Mention someone">
      {options.map((o, i) => (
        <li key={o.label} role="option" aria-selected={i === index}>
          <button type="button" className={`mention-option ${i === index ? 'on' : ''}`} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setIndex(i)} onClick={() => pick(o)}>
            <span className={`mention-avatar ${o.manu ? 'manu' : ''}`} aria-hidden>
              {o.manu ? <Sparkles size={12} /> : o.label.slice(0, 1).toUpperCase()}
            </span>
            <span className="mention-name">{o.label}</span>
            {o.manu && <span className="mention-hint">Ask in this thread</span>}
          </button>
        </li>
      ))}
    </ul>
  )

  const props = {
    onSelect: (e: SyntheticEvent<HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart ?? 0),
    onInput: (e: FormEvent<HTMLTextAreaElement>) => (setCaret(e.currentTarget.selectionStart ?? 0), setDismissed(null)),
    onBlur: () => setDismissed(at?.start ?? null),
    onFocus: () => setDismissed(null),
    'aria-expanded': open,
    'aria-autocomplete': 'list' as const,
  }
  return { menu, keyDown, props, reset: () => setCaret(0) }
}

/** The reply box under each comment: Enter sends, Shift+Enter adds a line, "@" mentions. */
function ReplyBox({ onSend, canAskManu, people }: { onSend: (text: string) => Promise<void>; canAskManu: boolean; people: string[] }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const mention = useMentions(text, setText, ref, people, canAskManu)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [text])

  const send = async () => {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    setError('')
    try {
      setText('')
      mention.reset()
      await onSend(value)
    } catch (e) {
      setText(value)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="comment-reply-box" onSubmit={(e) => (e.preventDefault(), send())}>
      {mention.menu}
      <textarea
        ref={ref}
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        {...mention.props}
        onKeyDown={(e) => {
          if (mention.keyDown(e)) return
          if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), send())
        }}
        placeholder={canAskManu ? 'Reply, or type @ to mention' : 'Reply'}
        aria-label="Reply"
      />
      <button className="icon-btn xs" disabled={!text.trim() || busy} aria-label="Send reply" title="Send">
        <ArrowUp size={14} />
      </button>
      {error && <p className="comment-error">{error}</p>}
    </form>
  )
}

function same(a: Record<string, number>, b: Record<string, number>) {
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => k in b && Math.abs(a[k] - b[k]) < 1)
}

/**
 * Watches text selection inside a block body and offers a "Comment" button next to it.
 * The quote is the selected text; the line is where it first appears in the block's text.
 */
export function useSelectionComment(body: RefObject<HTMLElement | null>, source: string, enabled: boolean) {
  const [pick, setPick] = useState<(CommentDraft & { x: number; y: number }) | null>(null)
  useEffect(() => {
    if (!enabled) return setPick(null)
    const onUp = () =>
      requestAnimationFrame(() => {
        const sel = window.getSelection()
        const el = body.current
        if (!sel || sel.isCollapsed || !el || !sel.rangeCount || !el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) return setPick(null)
        const quote = sel.toString().trim().replace(/\s+\n/g, '\n').slice(0, 2000)
        if (!quote) return setPick(null)
        const range = sel.getRangeAt(0)
        const rect = range.getBoundingClientRect()
        const host = el.getBoundingClientRect()
        setPick({ quote, line: lineOf(source, quote), ...contextOf(el, range, quote), x: rect.right - host.left, y: rect.top - host.top })
      })
    document.addEventListener('pointerup', onUp)
    document.addEventListener('keyup', onUp)
    return () => {
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('keyup', onUp)
    }
  }, [body, source, enabled])
  return [pick, () => setPick(null)] as const
}

function lineOf(source: string, quote: string): number | null {
  const first = quote.split('\n')[0].trim()
  if (!first) return null
  const lines = source.split('\n')
  const i = lines.findIndex((l) => l.includes(first) || l.replace(/[*_~+#>@-]/g, '').includes(first))
  return i < 0 ? null : i
}

const blockRanges = new Map<string, Range[]>()
function paintHighlights() {
  const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
  const HighlightCtor = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight
  if (!registry || !HighlightCtor) return
  registry.set('comment', new HighlightCtor(...[...blockRanges.values()].flat()))
}

/** The highlighted passages of a block (for hit-testing taps and hovers). */
export const commentRanges = (blockId: string) => blockRanges.get(blockId) ?? []

/** Marks the passage under the pointer, so it reads as something you can click. */
export function hoverHighlight(ranges: Range[]) {
  const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
  const HighlightCtor = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight
  if (!registry || !HighlightCtor) return
  if (ranges.length) registry.set('comment-hover', new HighlightCtor(...ranges))
  else registry.delete('comment-hover')
}

/** A short ripple over a passage, so a tap on it feels answered. */
export function pingRange(range: Range) {
  const marks = [...range.getClientRects()]
    .filter((r) => r.width > 1 && r.height > 1)
    .map((r) => {
      const m = document.createElement('span')
      m.className = 'comment-ping quick'
      Object.assign(m.style, { left: `${r.left - 3}px`, top: `${r.top - 2}px`, width: `${r.width + 6}px`, height: `${r.height + 4}px` })
      document.body.appendChild(m)
      return m
    })
  setTimeout(() => marks.forEach((m) => m.remove()), 900)
}

/** Marks every open comment's passage in the block with the CSS Custom Highlight API (where supported). */
export function useCommentHighlights(body: RefObject<HTMLElement | null>, blockId: string, anchors: Anchor[], deps: unknown) {
  const key = anchors.map((a) => `${a.prefix ?? ''}\u0001${a.quote}\u0001${a.suffix ?? ''}`).join('\u0000')
  useEffect(() => {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
    const HighlightCtor = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight
    const el = body.current
    if (!registry || !HighlightCtor || !el) return
    blockRanges.set(blockId, anchors.map((a) => findQuote(el, a)).filter((r): r is Range => !!r))
    paintHighlights()
    return () => {
      blockRanges.delete(blockId)
      paintHighlights()
    }
  }, [body, blockId, key, deps])
}

// ---- Finding a passage --------------------------------------------------------------
// A passage is matched on the block's visible text (all its text nodes joined). The quote alone can
// appear more than once, so each copy is scored by how much of the text just before and after it
// matches what surrounded the selection when the comment was made; the best copy wins (the first
// one on a tie, which is also what older comments without context get).

function textIndex(container: HTMLElement) {
  const nodes: { node: Text; start: number }[] = []
  let text = ''
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    nodes.push({ node: n, start: text.length })
    text += n.data
  }
  return { text, nodes }
}

function rangeAt(nodes: { node: Text; start: number }[], from: number, to: number): Range | null {
  // The start belongs to the node it falls inside; the end to the node it closes.
  const a = nodes.find(({ node, start }) => from >= start && from < start + node.data.length)
  const b = nodes.find(({ node, start }) => to > start && to <= start + node.data.length)
  if (!a || !b) return null
  const r = document.createRange()
  r.setStart(a.node, from - a.start)
  r.setEnd(b.node, to - b.start)
  return r
}

const needleOf = (quote: string) => quote.split('\n')[0].trim()
const squash = (s: string) => s.replace(/\s+/g, ' ')

/** How many characters match, walking outward from the passage (backwards for the prefix). */
function overlap(a: string, b: string, backwards: boolean) {
  const x = squash(a)
  const y = squash(b)
  let n = 0
  while (n < x.length && n < y.length && (backwards ? x[x.length - 1 - n] === y[y.length - 1 - n] : x[n] === y[n])) n++
  return n
}

/** The text before and after a selected passage, saved with a new comment. */
function contextOf(container: HTMLElement, range: Range, quote: string) {
  const { text } = textIndex(container)
  const before = document.createRange()
  before.setStart(container, 0)
  before.setEnd(range.startContainer, range.startOffset)
  const selStart = before.toString().length
  const needle = needleOf(quote)
  let at = text.indexOf(needle, selStart)
  if (at < 0) at = selStart
  return { prefix: text.slice(Math.max(0, at - CONTEXT), at), suffix: text.slice(at + needle.length, at + needle.length + CONTEXT) }
}

/** The range of a comment's passage inside a container: the copy that best matches its context. */
export function findQuote(container: HTMLElement, anchor: Anchor | string): Range | null {
  const a = typeof anchor === 'string' ? { quote: anchor } : anchor
  const needle = needleOf(a.quote)
  if (needle.length < 2) return null
  const { text, nodes } = textIndex(container)
  let best = -1
  let bestScore = -1
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    const score =
      (a.prefix ? overlap(text.slice(Math.max(0, at - CONTEXT * 2), at), a.prefix, true) : 0) +
      (a.suffix ? overlap(text.slice(at + needle.length, at + needle.length + CONTEXT * 2), a.suffix, false) : 0)
    if (score > bestScore) {
      best = at
      bestScore = score
    }
    if (!a.prefix && !a.suffix) break
  }
  return best < 0 ? null : rangeAt(nodes, best, best + needle.length)
}

// ---- Jumping to a comment -----------------------------------------------------------

const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Waits until scrolling settles (or a short timeout), so overlays land where the text ends up. */
function afterScroll(done: () => void) {
  let timer = setTimeout(finish, 700)
  let fired = false
  function finish() {
    if (fired) return
    fired = true
    clearTimeout(timer)
    window.removeEventListener('scrollend', onEnd, true)
    done()
  }
  function onEnd() {
    clearTimeout(timer)
    timer = setTimeout(finish, 60)
  }
  window.addEventListener('scrollend', onEnd, true)
}

/**
 * Scrolls a commented passage into view and draws a pulsing marker over it, or pulses the whole
 * block for a block comment (or when the passage has since been edited away).
 */
export function jumpToComment(block: HTMLElement, body: HTMLElement | null, anchor: Anchor) {
  const range = body && anchor.quote ? findQuote(body, anchor) : null
  const target = range?.startContainer.parentElement ?? block
  target.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: range ? 'center' : 'start' })
  afterScroll(() => {
    if (!range) {
      block.classList.remove('comment-flash')
      void block.offsetWidth // restart the animation
      block.classList.add('comment-flash')
      setTimeout(() => block.classList.remove('comment-flash'), 1800)
      return
    }
    const marks = [...range.getClientRects()]
      .filter((r) => r.width > 1 && r.height > 1)
      .map((r) => {
        const m = document.createElement('span')
        m.className = 'comment-ping'
        Object.assign(m.style, { left: `${r.left - 3}px`, top: `${r.top - 2}px`, width: `${r.width + 6}px`, height: `${r.height + 4}px` })
        document.body.appendChild(m)
        return m
      })
    setTimeout(() => marks.forEach((m) => m.remove()), 1900)
  })
}
