/** Size (and length, for video) of a picture or video before it's uploaded, so layouts don't jump. */
export function measureMedia(file: File): Promise<{ width?: number; height?: number; duration?: number }> {
  const url = URL.createObjectURL(file)
  const done = <T,>(v: T) => (URL.revokeObjectURL(url), v)
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(done({})), 8000)
    const finish = (v: { width?: number; height?: number; duration?: number }) => (clearTimeout(timer), resolve(done(v)))
    if (file.type.startsWith('video/') || /\.(mov|mp4|m4v|webm)$/i.test(file.name)) {
      const v = document.createElement('video')
      v.preload = 'metadata'
      v.muted = true
      v.onloadedmetadata = () => finish({ width: v.videoWidth || undefined, height: v.videoHeight || undefined, duration: Number.isFinite(v.duration) ? v.duration : undefined })
      v.onerror = () => finish({})
      v.src = url
    } else {
      const img = new Image()
      img.onload = () => finish({ width: img.naturalWidth || undefined, height: img.naturalHeight || undefined })
      img.onerror = () => finish({})
      img.src = url
    }
  })
}

export const isVideo = (mime: string) => mime.startsWith('video/')
export const isAudio = (mime: string) => mime.startsWith('audio/')

/** 8-character id prefix used in links, like blocks. */
export const itemSlug = (id: string) => id.slice(0, 8)
