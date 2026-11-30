import { useCallback, useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { ChevronLeft, ChevronRight, Download, ImagePlus, Link2, Play, Trash2, X } from 'lucide-react'
import { ManuSpark } from './Icons'
import {
  MAX_UPLOAD, MEDIA_ACCEPT, addBoardItem, deleteBoardItem, downloadUrl, listBoard, mediaMime, publicUrl, updateBoardItem, uploadFile,
  type BoardItem,
} from '../lib/supabase'
import { isVideo, itemSlug, measureMedia } from '../lib/media'

type Uploading = { key: string; name: string; preview: string; video: boolean; progress: number; ratio?: number; error?: string }

type Props = {
  project: string
  canEdit: boolean
  /** The item open in the viewer (8-character id prefix from the URL), if any. */
  openSlug?: string
  /** Bumps when someone else changed the project, to reload the board. */
  tick: number
  onOpen: (slug: string | null) => void
  onChanged: () => void
  onAsk?: (item: BoardItem) => void
  onFlash: (msg: string) => void
}

/** The project's moodboard: reference pictures and videos in a masonry grid, with a swipeable viewer. */
export function Moodboard({ project, canEdit, openSlug, tick, onOpen, onChanged, onAsk, onFlash }: Props) {
  const [items, setItems] = useState<BoardItem[] | null>(null)
  const [uploads, setUploads] = useState<Uploading[]>([])
  const [dropping, setDropping] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)

  const load = useCallback(() => listBoard(project).then(setItems, (e) => setError(e instanceof Error ? e.message : String(e))), [project])
  useEffect(() => {
    load()
  }, [load, tick])

  const add = (files: File[]) => {
    if (!canEdit) return
    for (const file of files) {
      const key = crypto.randomUUID()
      const mime = mediaMime(file)
      const preview = URL.createObjectURL(file)
      const set = (patch: Partial<Uploading>) => setUploads((all) => all.map((u) => (u.key === key ? { ...u, ...patch } : u)))
      setUploads((all) => [{ key, name: file.name, preview, video: !!mime && isVideo(mime), progress: 0 }, ...all])
      if (!mime) { set({ error: 'Only pictures and videos' }); continue }
      if (file.size > MAX_UPLOAD) { set({ error: 'Over 50 MB' }); continue }
      measureMedia(file).then(async (size) => {
        if (size.width && size.height) set({ ratio: size.width / size.height })
        try {
          const f = await uploadFile(project, file, (p) => set({ progress: p }), mime)
          const item = await addBoardItem(project, { ...f, ...size })
          setItems((all) => [item, ...(all ?? [])])
          setUploads((all) => all.filter((u) => u.key !== key))
          URL.revokeObjectURL(preview)
          onChanged()
        } catch (e) {
          set({ error: e instanceof Error ? e.message : 'Upload failed' })
        }
      })
    }
  }

  const onDragOver = (e: DragEvent) => {
    if (!canEdit || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    setDropping(true)
  }
  const onDrop = (e: DragEvent) => {
    if (!canEdit || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    setDropping(false)
    add([...e.dataTransfer.files])
  }

  const index = openSlug && items ? items.findIndex((i) => i.id.startsWith(openSlug.toLowerCase())) : -1

  const remove = async (item: BoardItem) => {
    if (!confirm(`Remove “${item.name || 'this item'}” from the moodboard?`)) return
    const at = items?.indexOf(item) ?? -1
    const next = items?.[at + 1] ?? items?.[at - 1]
    setItems((all) => all?.filter((i) => i.id !== item.id) ?? null)
    onOpen(next && next.id !== item.id ? itemSlug(next.id) : null)
    try {
      await deleteBoardItem(item.id)
      onChanged()
    } catch (e) {
      onFlash(e instanceof Error ? e.message : 'Couldn’t remove it')
      load()
    }
  }

  const saveCaption = async (item: BoardItem, caption: string) => {
    if (caption === item.caption) return
    setItems((all) => all?.map((i) => (i.id === item.id ? { ...i, caption } : i)) ?? null)
    try {
      await updateBoardItem(item.id, { caption })
      onChanged()
    } catch (e) {
      onFlash(e instanceof Error ? e.message : 'Couldn’t save the caption')
    }
  }

  const count = items?.length ?? 0
  return (
    <div
      className={`board ${dropping ? 'dropping' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
      onDrop={onDrop}
    >
      <header className="board-head">
        <div>
          <h1 className="board-title">Moodboard</h1>
          <p className="doc-sub">
            {items ? `${count} ${count === 1 ? 'reference' : 'references'}` : 'Loading…'} · shots, compositions, looks
          </p>
        </div>
        {canEdit && (
          <button className="btn primary" onClick={() => input.current?.click()}>
            <ImagePlus size={16} strokeWidth={1.9} /> <span>Add</span>
          </button>
        )}
        <input ref={input} type="file" accept={MEDIA_ACCEPT} multiple hidden onChange={(e) => (add([...(e.target.files ?? [])]), (e.target.value = ''))} />
      </header>

      {error && <p className="board-error">{error}</p>}

      {items && count === 0 && uploads.length === 0 ? (
        <button className="board-empty" onClick={() => canEdit && input.current?.click()} disabled={!canEdit}>
          <ImagePlus size={30} strokeWidth={1.4} />
          <strong>{canEdit ? 'Drop pictures and videos here' : 'Nothing on the moodboard yet'}</strong>
          {canEdit && <span className="muted">Reference shots, compositions, colour, locations, faces — or tap to choose files.</span>}
        </button>
      ) : (
        <div className="board-grid">
          {uploads.map((u) => (
            <figure key={u.key} className={`board-tile uploading ${u.error ? 'failed' : ''}`} style={u.ratio ? { aspectRatio: String(u.ratio) } : undefined}>
              {u.video ? <video src={u.preview} muted playsInline /> : <img src={u.preview} alt="" />}
              <span className="board-progress" style={{ transform: `scaleX(${u.progress})` }} />
              {u.error && (
                <figcaption className="board-tile-error">
                  {u.error}
                  <button onClick={() => setUploads((all) => all.filter((x) => x.key !== u.key))} aria-label="Dismiss"><X size={13} /></button>
                </figcaption>
              )}
            </figure>
          ))}
          {items?.map((item, i) => (
            <Tile key={item.id} item={item} delay={i} onOpen={() => onOpen(itemSlug(item.id))} />
          ))}
        </div>
      )}

      {dropping && (
        <div className="board-drop" aria-hidden>
          <ImagePlus size={34} strokeWidth={1.4} />
          <span>Drop to add to the moodboard</span>
        </div>
      )}

      {items && index >= 0 && (
        <Viewer
          items={items}
          index={index}
          canEdit={canEdit}
          onIndex={(i) => onOpen(itemSlug(items[i].id))}
          onClose={() => onOpen(null)}
          onCaption={saveCaption}
          onRemove={remove}
          onAsk={onAsk}
          onFlash={onFlash}
        />
      )}
      {items && openSlug && index < 0 && <MissingItem onClose={() => onOpen(null)} />}
    </div>
  )
}

function Tile({ item, delay, onOpen }: { item: BoardItem; delay: number; onOpen: () => void }) {
  const video = isVideo(item.mime)
  const ref = useRef<HTMLVideoElement>(null)
  const ratio = item.width && item.height ? item.width / item.height : undefined
  return (
    <figure className="board-tile" style={{ aspectRatio: ratio ? String(ratio) : undefined, animationDelay: `${Math.min(delay, 12) * 30}ms` }}>
      <button
        className="board-tile-btn"
        onClick={onOpen}
        onPointerEnter={(e) => e.pointerType === 'mouse' && ref.current?.play().catch(() => {})}
        onPointerLeave={() => ref.current && (ref.current.pause(), (ref.current.currentTime = 0))}
        aria-label={`Open ${item.name || 'item'}`}
      >
        {video ? (
          <video ref={ref} src={`${publicUrl(item.path)}#t=0.1`} muted loop playsInline preload="metadata" />
        ) : (
          <img src={publicUrl(item.path)} alt={item.caption || item.name} loading="lazy" decoding="async" />
        )}
        {video && (
          <span className="board-badge">
            <Play size={10} fill="currentColor" strokeWidth={0} />
            {item.duration ? clock(item.duration) : null}
          </span>
        )}
      </button>
      {item.caption && <figcaption className="board-caption">{item.caption}</figcaption>}
    </figure>
  )
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

/** Full-screen viewer: swipe or use the arrows to move between items; Esc closes. */
function Viewer({
  items, index, canEdit, onIndex, onClose, onCaption, onRemove, onAsk, onFlash,
}: {
  items: BoardItem[]
  index: number
  canEdit: boolean
  onIndex: (i: number) => void
  onClose: () => void
  onCaption: (item: BoardItem, caption: string) => void
  onRemove: (item: BoardItem) => void
  onAsk?: (item: BoardItem) => void
  onFlash: (msg: string) => void
}) {
  const item = items[index]
  const [caption, setCaption] = useState(item.caption)
  const [drag, setDrag] = useState(0)
  const [dir, setDir] = useState<'next' | 'prev' | ''>('')
  const start = useRef<{ x: number; y: number; id: number } | null>(null)
  const go = useCallback(
    (step: number) => {
      const next = index + step
      if (next < 0 || next >= items.length) return
      setDir(step > 0 ? 'next' : 'prev')
      onIndex(next)
    },
    [index, items.length, onIndex],
  )

  useEffect(() => setCaption(item.caption), [item.id, item.caption])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('textarea, input')) {
        if (e.key === 'Escape') (e.target as HTMLElement).blur()
        return
      }
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
    }
  }, [go, onClose])

  // Preload the neighbours so swiping feels instant.
  useEffect(() => {
    for (const n of [items[index + 1], items[index - 1]]) if (n && !isVideo(n.mime)) new Image().src = publicUrl(n.path)
  }, [items, index])

  const down = (e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse' || (e.target as HTMLElement).closest('video, button, textarea')) return
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
  }
  const move = (e: ReactPointerEvent) => {
    if (!start.current || start.current.id !== e.pointerId) return
    const dx = e.clientX - start.current.x
    if (Math.abs(dx) > Math.abs(e.clientY - start.current.y)) setDrag(dx)
  }
  const up = (e: ReactPointerEvent) => {
    if (!start.current) return
    const dx = e.clientX - start.current.x
    const dy = e.clientY - start.current.y
    start.current = null
    setDrag(0)
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1)
    else if (dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.5) onClose()
  }

  const copyLink = async () => {
    const url = window.location.href
    const ok = await (navigator.clipboard?.writeText(url).then(() => true, () => false) ?? Promise.resolve(false))
    onFlash(ok ? 'Link copied' : url)
  }

  const video = isVideo(item.mime)
  return (
    <div className="viewer" role="dialog" aria-label={item.name || 'Moodboard item'} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => (start.current = null, setDrag(0))}>
      <div className="viewer-top">
        <span className="viewer-count">{index + 1} / {items.length}</span>
        <div className="viewer-actions">
          {onAsk && (
            <button className="viewer-btn ask" onClick={() => onAsk(item)} title="Ask Manu AI about this">
              <ManuSpark size={16} /> <span className="hide-sm">Ask Manu</span>
            </button>
          )}
          <button className="viewer-btn" onClick={copyLink} title="Copy link" aria-label="Copy link"><Link2 size={18} /></button>
          <a className="viewer-btn" href={downloadUrl(item.path, item.name)} title="Download" aria-label="Download"><Download size={18} /></a>
          {canEdit && <button className="viewer-btn" onClick={() => onRemove(item)} title="Remove" aria-label="Remove"><Trash2 size={18} /></button>}
          <button className="viewer-btn" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={20} /></button>
        </div>
      </div>

      <div className="viewer-stage" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {index > 0 && (
          <button className="viewer-nav prev" onClick={() => go(-1)} aria-label="Previous"><ChevronLeft size={26} /></button>
        )}
        <div key={item.id} className={`viewer-media ${dir}`} style={drag ? { transform: `translateX(${drag}px)`, transition: 'none' } : undefined}>
          {video ? (
            <video src={publicUrl(item.path)} controls autoPlay playsInline style={item.width && item.height ? { aspectRatio: `${item.width} / ${item.height}` } : undefined} />
          ) : (
            <img src={publicUrl(item.path)} alt={item.caption || item.name} draggable={false} />
          )}
        </div>
        {index < items.length - 1 && (
          <button className="viewer-nav next" onClick={() => go(1)} aria-label="Next"><ChevronRight size={26} /></button>
        )}
      </div>

      <div className="viewer-foot">
        {canEdit ? (
          <textarea
            className="viewer-caption"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            onBlur={() => onCaption(item, caption.trim())}
            placeholder="Add a note — what to take from this shot"
            rows={1}
            maxLength={2000}
          />
        ) : (
          item.caption && <p className="viewer-caption static">{item.caption}</p>
        )}
        <p className="viewer-meta">{item.name} · added by {item.authorName}</p>
      </div>
    </div>
  )
}

function MissingItem({ onClose }: { onClose: () => void }) {
  return (
    <div className="viewer" role="dialog">
      <div className="viewer-top">
        <span />
        <button className="viewer-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
      </div>
      <div className="viewer-stage">
        <p className="viewer-missing">This picture isn’t on the moodboard any more.</p>
      </div>
    </div>
  )
}
