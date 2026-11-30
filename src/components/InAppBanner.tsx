import { useState } from 'react'
import { X } from 'lucide-react'

const UA = typeof navigator === 'undefined' ? '' : navigator.userAgent
const IN_APP = /Instagram|FBAN|FBAV|FB_IAB|FBIOS|LinkedInApp|Twitter|Snapchat|TikTok|musical_ly|Bytedance|Line\/|Pinterest/i.test(UA)
const ANDROID = /Android/i.test(UA)
const KEY = 'manuscript:in-app-dismissed'

function dismissedBefore() {
  try { return sessionStorage.getItem(KEY) === '1' } catch { return false }
}

/** Instagram, LinkedIn and friends open links in a cut-down browser; offer the real one. */
export function InAppBanner() {
  const [hidden, setHidden] = useState(() => !IN_APP || dismissedBefore())
  if (hidden) return null
  const close = () => {
    try { sessionStorage.setItem(KEY, '1') } catch { /* ignore */ }
    setHidden(true)
  }
  const { host, pathname, search } = window.location
  const intent = `intent://${host}${pathname}${search}#Intent;scheme=https;S.browser_fallback_url=${encodeURIComponent(window.location.href)};end`
  return (
    <div className="in-app-banner" role="status">
      <p>
        {ANDROID ? (
          <>For the best experience, <a href={intent}>open Manuscript in your browser</a>.</>
        ) : (
          <>For the best experience, tap <b>•••</b> and choose <b>Open in browser</b>.</>
        )}
      </p>
      <button onClick={close} aria-label="Dismiss"><X size={16} /></button>
    </div>
  )
}
