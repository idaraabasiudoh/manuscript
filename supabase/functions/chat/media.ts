// Pictures, videos and audio for Manu AI: chat attachments, moodboard items, file blocks and YouTube links.
// Small files go inline with the request; larger ones (most videos) go through the provider's file upload,
// which is cached per storage path for as long as the provider keeps the file.
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'

export type MediaPart = { inlineData: { mimeType: string; data: string } } | { fileData: { mimeType?: string; fileUri: string } }

const INLINE_LIMIT = 14 * 1024 * 1024
const FILE_TTL = 40 * 60 * 60 * 1000
const uploaded = new Map<string, { uri: string; mime: string; at: number }>()

const SUPPORTED = /^(image\/(png|jpeg|webp|heic|heif)|video\/(mp4|quicktime|webm|mpeg)|audio\/(mpeg|mp3|mp4|wav|x-wav|ogg|webm|aac|flac|x-m4a)|application\/pdf)$/
export const canSee = (mime: string) => SUPPORTED.test(mime)

function publicUrl(path: string) {
  const base = Deno.env.get('SUPABASE_URL')!.replace(/\/+$/, '')
  return `${base}/storage/v1/object/public/project-files/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** Model-ready parts for a stored file. `budget` tracks how much has been sent inline in this request. */
export async function mediaPart(apiKey: string, path: string, mime: string, budget: { inline: number }): Promise<MediaPart | null> {
  if (!canSee(mime)) return null
  const mimeType = mime === 'audio/x-m4a' ? 'audio/mp4' : mime === 'audio/mp3' ? 'audio/mpeg' : mime
  const cached = uploaded.get(path)
  if (cached && Date.now() - cached.at < FILE_TTL) return { fileData: { mimeType: cached.mime, fileUri: cached.uri } }

  const res = await fetch(publicUrl(path))
  if (!res.ok) return null
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length + budget.inline <= INLINE_LIMIT && !mime.startsWith('video/')) {
    budget.inline += bytes.length
    return { inlineData: { mimeType, data: encodeBase64(bytes) } }
  }
  const uri = await uploadToProvider(apiKey, bytes, mimeType, path.split('/').pop() ?? 'file')
  if (!uri) return null
  uploaded.set(path, { uri, mime: mimeType, at: Date.now() })
  return { fileData: { mimeType, fileUri: uri } }
}

/** Resumable upload, then wait until the provider has processed it (videos take a few seconds). */
async function uploadToProvider(apiKey: string, bytes: Uint8Array, mimeType: string, name: string): Promise<string | null> {
  const start = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytes.length),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: name.slice(0, 100) } }),
  })
  const url = start.headers.get('x-goog-upload-url')
  if (!start.ok || !url) {
    console.error('File upload start failed', start.status, await start.text())
    return null
  }
  const done = await fetch(url, {
    method: 'POST',
    headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize', 'content-length': String(bytes.length) },
    body: bytes as Uint8Array<ArrayBuffer>,
  })
  if (!done.ok) {
    console.error('File upload failed', done.status, await done.text())
    return null
  }
  let file = (await done.json()).file as { name: string; uri: string; state?: string }
  for (let i = 0; i < 40 && file.state === 'PROCESSING'; i++) {
    await new Promise((r) => setTimeout(r, 1500))
    const check = await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}`, { headers: { 'x-goog-api-key': apiKey } })
    if (!check.ok) return null
    file = await check.json()
  }
  if (file.state && file.state !== 'ACTIVE') {
    console.error('File not usable', file.state)
    return null
  }
  return file.uri
}

/** Public YouTube videos the model can watch directly (other social sites can't be read). */
export function youtubeLinks(text: string): string[] {
  const found = new Set<string>()
  for (const m of text.matchAll(/https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/g)) {
    found.add(`https://www.youtube.com/watch?v=${m[1]}`)
  }
  return [...found].slice(0, 2)
}
