// Keeping the writer's place when blocks switch between reading and editing.
//
// The rendered text and the editor differ in height (markup, toolbars, the comments column), so
// keeping the scroll offset isn't enough. Before the switch we note which words sit at a point on
// screen (the middle of the view, or where the writer double-clicked); afterwards we find those
// words again, in the editor's source or in the rendered text, and scroll so they're back at the
// same height on screen.

export type Anchor = {
  blockId: string
  /** A few words at the point, in order. */
  words: string[]
  /** Which of `words` the point fell on. */
  at: number
  /** Where the point was, from the top of the viewport. */
  screenY: number
  /** Fallback: how far down the block the point was (0–1). */
  fraction: number
  /** How far through the block's text the point was (0–1), to choose between repeated passages. */
  ratio?: number
}

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’]*/gu

function wordsAround(text: string, index: number) {
  const all = [...text.matchAll(WORD)]
  if (!all.length) return null
  let i = all.findIndex((m) => m.index! + m[0].length >= index)
  if (i < 0) i = all.length - 1
  const from = Math.max(0, i - 4)
  const to = Math.min(all.length, i + 5)
  return { words: all.slice(from, to).map((m) => m[0]), at: i - from }
}

/** Index in `text` of the anchor word, matching the run of words loosely (markup between is fine). */
function findWords(text: string, words: string[], at: number, ratio = 0): number | null {
  const near = ratio * text.length
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Try the whole run, then shorter runs around the anchor word.
  for (let span = words.length; span >= 1; span--) {
    for (let start = Math.max(0, at - span + 1); start <= at && start + span <= words.length; start++) {
      const run = words.slice(start, start + span)
      const re = new RegExp(run.map(esc).join('[^\\p{L}\\p{N}]+'), 'gu')
      // The same words can appear more than once: take the copy closest to where we expect it.
      let m: RegExpExecArray | null = null
      for (let x = re.exec(text); x; x = re.exec(text)) if (!m || Math.abs(x.index - near) < Math.abs(m.index - near)) m = x
      if (!m) continue
      // Step forward to the anchor word inside the match.
      let pos = m.index
      for (let k = start; k < at; k++) {
        const w = new RegExp(esc(words[k]), 'u').exec(text.slice(pos))
        if (w) pos += w.index + w[0].length
      }
      const w = new RegExp(esc(words[at]), 'u').exec(text.slice(pos))
      return w ? pos + w.index : m.index
    }
    if (span <= 2) break
  }
  // The anchor word itself isn't there (it was in a control that reads differently): use the
  // nearest neighbours instead, as a pair, then alone if they're distinctive.
  for (let d = 1; d < words.length; d++) {
    for (const k of [at + d, at - d]) {
      if (k < 0 || k >= words.length) continue
      const pair = k + 1 < words.length ? [words[k], words[k + 1]] : null
      const tries = [pair && new RegExp(pair.map(esc).join('[^\\p{L}\\p{N}]+'), 'u'), words[k].length >= 4 && new RegExp(esc(words[k]), 'u')]
      for (const re of tries) {
        const m = re && re.exec(text)
        if (m) return m.index
      }
    }
  }
  return null
}

// ---- Textareas: character ⇄ height, measured with an off-screen copy ----------------------

function mirrorOf(ta: HTMLTextAreaElement) {
  const cs = getComputedStyle(ta)
  const m = document.createElement('div')
  for (const p of ['font', 'letterSpacing', 'lineHeight', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing', 'tabSize', 'textIndent', 'wordSpacing', 'textTransform'] as const)
    (m.style as unknown as Record<string, string>)[p] = cs[p] as string
  Object.assign(m.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', width: `${ta.offsetWidth}px` })
  document.body.appendChild(m)
  return m
}

/** Height of character `index` from the top of the textarea. */
function caretTop(ta: HTMLTextAreaElement, index: number) {
  const m = mirrorOf(ta)
  m.textContent = ta.value.slice(0, index)
  const mark = document.createElement('span')
  mark.textContent = '​'
  m.appendChild(mark)
  const y = mark.offsetTop
  m.remove()
  return y
}

/** The character at height `y` from the top of the textarea. */
function indexAtTop(ta: HTMLTextAreaElement, y: number) {
  const m = mirrorOf(ta)
  const mark = document.createElement('span')
  mark.textContent = '​'
  let lo = 0
  let hi = ta.value.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    m.textContent = ta.value.slice(0, mid)
    m.appendChild(mark)
    if (mark.offsetTop <= y) lo = mid
    else hi = mid - 1
  }
  m.remove()
  return lo
}

// ---- A block's text: rendered text and editor fields, in reading order ---------------------

type Field = HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement
type Segment = { start: number; node: Text; field?: undefined } | { start: number; field: Field; node?: undefined }

const SKIP = 'button, label, .editor-bar, .editor-top, .comment-pick, .editor-recorder, .editor-preview, [aria-hidden="true"]'
const isField = (el: Element): el is Field => el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && (el.type === 'text' || el.type === ''))

function segmentsOf(root: HTMLElement) {
  const segs: Segment[] = []
  let text = ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => {
      if (n instanceof Element) {
        if (n.matches(SKIP)) return NodeFilter.FILTER_REJECT
        if (isField(n)) return NodeFilter.FILTER_ACCEPT
        // Hidden parts (a closed preview, say) don't count; wrappers drawn as their children do.
        if (n.getClientRects().length === 0 && getComputedStyle(n).display !== 'contents') return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_SKIP
      }
      // A field's own text child is its stale initial value; its live value is read from the field.
      const parent = n.parentElement
      return parent && isField(parent) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    },
  })
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Element) {
      if (!isField(n)) continue
      segs.push({ start: text.length, field: n })
      text += (n instanceof HTMLSelectElement ? n.selectedOptions[0]?.text ?? '' : n.value) + ' \n '
    } else {
      segs.push({ start: text.length, node: n as Text })
      text += (n as Text).data + ' '
    }
  }
  return { text, segs }
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y)
    return p ? { node: p.offsetNode, offset: p.offset } : null
  }
  const r = document.caretRangeFromPoint?.(x, y)
  return r ? { node: r.startContainer, offset: r.startOffset } : null
}

/** The character of the block's text at a point on screen. */
function indexAtPoint(body: HTMLElement, x: number, y: number) {
  const { text, segs } = segmentsOf(body)
  // A field under the point (or the nearest one on that line).
  const hitEl = document.elementFromPoint(x, y)
  const fieldSeg = segs.find((s) => s.field && (s.field === hitEl || s.field.contains(hitEl)))
  if (fieldSeg?.field) {
    const f = fieldSeg.field
    const r = f.getBoundingClientRect()
    const i = f instanceof HTMLTextAreaElement ? indexAtTop(f, y - r.top + f.scrollTop) : 0
    return { text, index: fieldSeg.start + i }
  }
  const caret = caretAt(x, y)
  const seg = caret && segs.find((s) => s.node === caret.node)
  if (seg) return { text, index: seg.start + caret!.offset }
  // Otherwise: whatever segment sits closest to that height.
  let best: { s: Segment; d: number } | null = null
  for (const s of segs) {
    let r: DOMRect
    if (s.field) r = s.field.getBoundingClientRect()
    else {
      const range = document.createRange()
      range.selectNodeContents(s.node!)
      r = range.getBoundingClientRect()
    }
    if (!r.height) continue
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
    if (!best || d < best.d) best = { s, d }
    if (d === 0) break
  }
  return best ? { text, index: best.s.start } : null
}

/** Notes the words at height `screenY` (default: the middle of the scroller). */
export function captureAnchor(scroller: HTMLElement, screenY?: number, screenX?: number): Anchor | null {
  const box = scroller.getBoundingClientRect()
  const y = screenY ?? box.top + box.height / 2
  const blocks = [...scroller.querySelectorAll<HTMLElement>('.block[id^="block-"]')]
  const block =
    blocks.find((b) => {
      const r = b.getBoundingClientRect()
      return y >= r.top && y <= r.bottom
    }) ??
    blocks.reduce<HTMLElement | null>((best, b) => {
      const r = b.getBoundingClientRect()
      const d = Math.min(Math.abs(r.top - y), Math.abs(r.bottom - y))
      if (!best) return b
      const br = best.getBoundingClientRect()
      return d < Math.min(Math.abs(br.top - y), Math.abs(br.bottom - y)) ? b : best
    }, null)
  if (!block) return null
  const blockId = block.id.slice('block-'.length)
  const br = block.getBoundingClientRect()
  const fraction = br.height ? Math.min(1, Math.max(0, (y - br.top) / br.height)) : 0
  const base = { blockId, words: [] as string[], at: 0, screenY: y, fraction }
  const body = block.querySelector<HTMLElement>('.block-body')
  if (!body) return base
  const sr = body.getBoundingClientRect()
  if (y < sr.top || y > sr.bottom) return base
  const x = screenX ?? sr.left + Math.min(sr.width / 2, 160)
  const hit = indexAtPoint(body, x, y)
  const found = hit && wordsAround(hit.text, hit.index)
  return found ? { ...base, ...found, ratio: hit.text.length ? hit.index / hit.text.length : 0 } : base
}

/** Where the anchor is now, from the top of the viewport. */
function locate(a: Anchor, scroller: HTMLElement): number | null {
  const block = scroller.querySelector<HTMLElement>(`#block-${CSS.escape(a.blockId)}`)
  if (!block) return null
  const br = block.getBoundingClientRect()
  const fallback = br.top + a.fraction * br.height
  const body = block.querySelector<HTMLElement>('.block-body')
  if (!body || !a.words.length) return fallback
  const { text, segs } = segmentsOf(body)
  const index = findWords(text, a.words, a.at, a.ratio)
  if (index === null) return fallback
  let seg: Segment | undefined
  for (const s of segs) if (s.start <= index) seg = s
  if (!seg) return fallback
  if (seg.field) {
    const f = seg.field
    const r = f.getBoundingClientRect()
    if (!(f instanceof HTMLTextAreaElement)) return r.top + r.height / 2
    const cs = getComputedStyle(f)
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5
    return r.top + caretTop(f, Math.min(index - seg.start, f.value.length)) - f.scrollTop + line / 2
  }
  const node = seg.node!
  const off = Math.min(index - seg.start, Math.max(0, node.data.length - 1))
  const range = document.createRange()
  range.setStart(node, off)
  range.setEnd(node, Math.min(node.data.length, off + 1))
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
  return rect.height ? rect.top + rect.height / 2 : fallback
}

/** Scrolls so the anchor's words are back where they were on screen. */
export function restoreAnchor(a: Anchor, scroller: HTMLElement) {
  const y = locate(a, scroller)
  if (y === null) return
  const delta = y - a.screenY
  if (Math.abs(delta) >= 1) scroller.scrollTop += delta
}
