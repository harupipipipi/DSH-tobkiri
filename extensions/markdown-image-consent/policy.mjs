// This factory is also embedded in the client at build time. No Node imports,
// service credentials, URL history, or Host-side retrieval.
export function imagePolicy() {
  const maxBytes = 5 * 1024 * 1024
  const maxPixels = 12_000_000

  // This is a browser-side *name* policy, not a DNS/private network boundary.
  // Reject every IP literal (URL canonicalizes non-decimal IPv4) and bare names.
  function destination(value, pageOrigin) {
    let url, page
    try {
      url = new URL(value)
      page = new URL(pageOrigin)
    } catch { return {} }
    const origin = url.origin
    const host = url.hostname
    if (!/^https:\/\//i.test(value) || url.protocol !== 'https:' || url.port ||
        url.username || url.password || host === page.hostname ||
        value.length > 2048 || url.href.length > 2048 || /[\\\s]/u.test(value) ||
        host.length > 253 || !host.includes('.') ||
        !host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
        /(?:^|\.)(?:\d+|localhost|local|localdomain|internal|lan|home|corp|onion|arpa)$/.test(host)) {
      return { origin }
    }
    url.hash = ''
    return { origin, href: url.href }
  }

  // Inspect raster dimensions before handing bytes to the browser decoder.
  // No SVG, thumbnails with unknown dimensions, or animated PNG/WebP.
  function raster(bytes, mime) {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const u16 = i => data.getUint16(i)
    const u32 = i => data.getUint32(i)
    const fits = (w, h) => w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= maxPixels
    if (bytes.length < 24) return false
    if (mime === 'image/png') {
      if (u32(0) !== 0x89504e47 || u32(4) !== 0x0d0a1a0a ||
          u32(8) !== 13 || u32(12) !== 0x49484452 || !fits(u32(16), u32(20))) return false
      for (let i = 8; i + 12 <= bytes.length; i += 12 + u32(i)) {
        const tag = u32(i + 4)
        if (tag === 0x6163544c || i + 12 + u32(i) > bytes.length) return false // acTL
        if (tag === 0x49454e44) return true // IEND
      }
    }
    if (mime === 'image/jpeg' && u16(0) === 0xffd8) {
      for (let i = 2; i + 8 < bytes.length && bytes[i] === 0xff;) {
        const marker = bytes[i + 1]
        if (marker === 0xff) { i++; continue }
        if (marker === 0xda || marker === 0xd9) return false
        const size = u16(i + 2)
        if (size < 2 || i + 2 + size > bytes.length) return false
        if (marker >= 0xc0 && marker <= 0xc2) return size >= 8 && fits(u16(i + 7), u16(i + 5))
        i += 2 + size
      }
    }
    if (mime === 'image/webp' && u32(0) === 0x52494646 && u32(8) === 0x57454250) {
      const format = u32(12)
      if (format === 0x56503820 && bytes.length >= 30 && u16(23) === 0x9d01 && bytes[25] === 0x2a) {
        return fits(data.getUint16(26, true) & 16383, data.getUint16(28, true) & 16383)
      }
      if (format === 0x5650384c && bytes.length >= 25 && bytes[20] === 0x2f) {
        const dims = data.getUint32(21, true)
        return fits((dims & 16383) + 1, ((dims >>> 14) & 16383) + 1)
      }
    }
    return false
  }

  async function request(href, signal, pageOrigin, get) {
    if (!href || destination(href, pageOrigin).href !== href) throw new Error('Image not allowed')
    const response = await get(href, {
      mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer',
      redirect: 'error', cache: 'no-store', signal,
    })
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.status !== 200 || response.redirected ||
        (response.url && response.url !== href) ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(mime) ||
        Number(response.headers.get('content-length')) > maxBytes || !response.body) {
      throw new Error('Image not available')
    }
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) throw new Error('Image too large')
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const blob = new Blob(chunks, { type: mime })
    if (!raster(new Uint8Array(await blob.arrayBuffer()), mime)) throw new Error('Image rejected')
    return blob
  }

  return { destination, request }
}
