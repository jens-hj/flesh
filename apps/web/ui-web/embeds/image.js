// Image loaded through `apiFetch` (auth and mesh proxy apply), shown as a blob URL, with a lightbox.
import { h, icon, iconButton } from '../icons.js'

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon' }
const typeFor = name => TYPES[/\.([a-z0-9]+)(?:[?#]|$)/i.exec(name ?? '')?.[1]?.toLowerCase()] ?? ''

/** Only same-origin API paths and inline image data. Remote hotlinks would leak that the user is viewing. */
export function imageUrl(props = {}, thread = '') {
  const src = String(props.src ?? '')
  if (/^data:image\//i.test(src)) return src
  if (/^\/api\/(?!.*\.\.)/.test(src)) return src
  if (props.attachmentId) return `/api/attachments/${encodeURIComponent(props.attachmentId)}/raw`
  if (props.path) return `/api/files/read?${new URLSearchParams({ ...(thread && { thread }), path: props.path })}`
  return ''
}

/** The mesh proxy carries text only, so `/api/files/read` returns base64 in JSON. */
async function toBlob(res, name) {
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim()
  if (type !== 'application/json') {
    const blob = await res.blob()
    const kind = blob.type.startsWith('image/') ? blob.type : typeFor(name)
    if (!kind) throw new Error('Not an image.')
    return blob.type === kind ? blob : new Blob([blob], { type: kind })
  }
  const body = await res.json()
  if (body.truncated) throw new Error('Image is too large to preview.')
  const kind = typeFor(body.path ?? name)
  if (!kind) throw new Error('Not an image.')
  const data = body.encoding === 'base64' ? Uint8Array.from(atob(body.text), c => c.charCodeAt(0)) : body.text
  return new Blob([data], { type: kind })
}

export function mount(root, ctx) {
  let d = ctx.descriptor, abort = null, objectUrl = '', box = null
  const img = h('img', { class: 'fi-img', decoding: 'async', draggable: 'false' })
  const open = h('button', { type: 'button', class: 'fi-open', onClick: zoom }, img)
  const caption = h('figcaption', { class: 'fi-cap' })
  const note = h('div', { class: 'flesh-embed-note' })
  root.append(h('figure', { class: 'fi' }, open, caption), note)
  img.addEventListener('error', () => { if (img.getAttribute('src')) fail('This image could not be decoded.') })

  function fail(text) {
    note.textContent = text
    note.style.setProperty('display', text ? 'block' : 'none')
    open.style.setProperty('display', text ? 'none' : 'block')
  }
  function release() {
    box?.close()
    img.removeAttribute('src')
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = ''
  }
  function zoom() {
    if (box || !img.getAttribute('src')) return
    const dialog = box = h('dialog', { class: 'fi-box', 'aria-label': d.props?.alt || 'Image' },
      h('img', { src: img.getAttribute('src'), alt: d.props?.alt ?? '' }), iconButton('close', 'Close', () => dialog.close()))
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close() })
    for (const type of ['keydown', 'pointerdown', 'wheel']) dialog.addEventListener(type, e => e.stopPropagation())
    dialog.addEventListener('close', () => { box = null; dialog.remove(); open.focus({ preventScroll: true }) })
    document.body.appendChild(dialog)
    dialog.showModal()
  }
  async function loadImage() {
    abort?.abort()
    release()
    const p = d.props ?? {}
    const alt = p.alt ?? ''
    img.alt = alt
    open.setAttribute('aria-label', alt ? `Enlarge: ${alt}` : 'Enlarge image')
    img.style.setProperty('object-fit', p.fit === 'cover' ? 'cover' : 'contain')
    caption.textContent = p.caption ?? alt
    caption.style.setProperty('display', caption.textContent ? 'block' : 'none')
    const url = imageUrl(p, d.thread_id)
    if (!url) { fail('No image.'); return }
    if (url.startsWith('data:')) { img.setAttribute('src', url); fail(''); return }
    const mine = abort = new AbortController()
    fail('Loading…')
    try {
      const res = await ctx.apiFetch(url, { signal: mine.signal })
      if (!res.ok) throw new Error(`Could not load the image (HTTP ${res.status}).`)
      const blob = await toBlob(res, p.path ?? p.src ?? p.name)
      if (mine.signal.aborted) return
      objectUrl = URL.createObjectURL(blob)
      img.setAttribute('src', objectUrl)
      fail('')
    } catch (err) {
      if (!mine.signal.aborted) fail(err.message)
    }
  }
  loadImage()
  return { update(next) { d = next; loadImage() }, destroy() { abort?.abort(); release() } }
}
