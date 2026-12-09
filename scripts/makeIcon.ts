/**
 * Generates the application icon set from code: build/icon.ico for Windows and
 * build/icon.png for Linux.
 *
 * Drawn with signed distance fields rather than rasterised from an SVG, so each
 * size is rendered at its own resolution with analytic antialiasing. A 16px
 * icon downscaled from 256px turns to mush; one drawn at 16px stays legible.
 *
 * Run with: npm run icon
 */
import { deflateSync } from 'zlib'
import { mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

// --- Colours (matching the app's accent) -----------------------------------

const TOP: RGB = [0x5a, 0x97, 0xff]
const BOTTOM: RGB = [0x2b, 0x5a, 0xc4]
const GLYPH: RGB = [0xff, 0xff, 0xff]

type RGB = [number, number, number]

// --- Signed distance fields -------------------------------------------------

/** Distance to a rounded rectangle; negative inside, positive outside. */
function roundedRect(
  px: number,
  py: number,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  radius: number
): number {
  const r = Math.min(radius, halfW, halfH)
  const dx = Math.abs(px - cx) - (halfW - r)
  const dy = Math.abs(py - cy) - (halfH - r)
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0))
  const inside = Math.min(Math.max(dx, dy), 0)
  return outside + inside - r
}

/** Convert a distance to pixel coverage, antialiased over one pixel width. */
function coverage(distance: number, aa: number): number {
  const t = 0.5 - distance / aa
  return t <= 0 ? 0 : t >= 1 ? 1 : t
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Composite a solid colour over a buffer at one pixel, respecting alpha. */
function over(dst: number[], src: RGB, alpha: number): void {
  if (alpha <= 0) return
  const outA = alpha + dst[3] * (1 - alpha)
  if (outA <= 0) {
    dst[0] = dst[1] = dst[2] = dst[3] = 0
    return
  }
  for (let i = 0; i < 3; i++) {
    dst[i] = (src[i] * alpha + dst[i] * dst[3] * (1 - alpha)) / outA
  }
  dst[3] = outA
}

/**
 * Render the icon at one size as straight (non-premultiplied) RGBA.
 *
 * The mark is a rounded tile carrying a monitor outline: a screen, a neck and a
 * base. At small sizes the stand strokes are widened a little so they survive.
 */
function render(size: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4)
  // One pixel expressed in the 0..1 coordinate space, used as the AA width.
  const aa = 1.25 / size
  // Thin strokes vanish below ~32px, so scale them up as the icon shrinks.
  const boost = size <= 20 ? 1.9 : size <= 32 ? 1.45 : size <= 48 ? 1.15 : 1
  const stroke = 0.0235 * boost

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) / size
      const py = (y + 0.5) / size
      const pixel = [0, 0, 0, 0]

      // Tile, with a vertical gradient.
      const tile = roundedRect(px, py, 0.5, 0.5, 0.465, 0.465, 0.225)
      const tileAlpha = coverage(tile, aa)
      if (tileAlpha > 0) {
        const t = Math.min(1, Math.max(0, (py - 0.04) / 0.92))
        const colour: RGB = [
          mix(TOP[0], BOTTOM[0], t),
          mix(TOP[1], BOTTOM[1], t),
          mix(TOP[2], BOTTOM[2], t)
        ]
        over(pixel, colour, tileAlpha)
      }

      // Monitor outline: a ring around the screen rectangle.
      const screen = roundedRect(px, py, 0.5, 0.45, 0.275, 0.195, 0.05 * boost)
      const ring = Math.abs(screen) - stroke
      let glyph = coverage(ring, aa)

      // Neck and base of the stand.
      const neck = roundedRect(px, py, 0.5, 0.685, 0.048 * boost, 0.05, 0.012)
      glyph = Math.max(glyph, coverage(neck, aa))
      const baseBar = roundedRect(px, py, 0.5, 0.765, 0.15, 0.031 * boost, 0.031)
      glyph = Math.max(glyph, coverage(baseBar, aa))

      // Keep the glyph inside the tile so nothing bleeds past the corners.
      over(pixel, GLYPH, glyph * tileAlpha)

      const i = (y * size + x) * 4
      out[i] = Math.round(pixel[0])
      out[i + 1] = Math.round(pixel[1])
      out[i + 2] = Math.round(pixel[2])
      out[i + 3] = Math.round(pixel[3] * 255)
    }
  }
  return out
}

// --- PNG encoding -----------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typeAndData))
  return Buffer.concat([length, typeAndData, crc])
}

function encodePng(rgba: Uint8ClampedArray, size: number): Buffer {
  // Filter type 0 (none) on every row keeps this simple; zlib does the work.
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < size * 4; x++) {
      raw[rowStart + 1 + x] = rgba[y * size * 4 + x]
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // colour type: truecolour with alpha
  ihdr[10] = 0 // deflate
  ihdr[11] = 0 // adaptive filtering
  ihdr[12] = 0 // no interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

// --- ICO encoding -----------------------------------------------------------

/**
 * A 32-bit BGRA DIB for an ICO entry.
 *
 * ICO stores the image bottom-up, with the header's height doubled to account
 * for an AND mask that follows. The mask is redundant for 32-bit images because
 * the alpha channel carries transparency, but it must still be present and
 * correctly sized or Windows refuses the entry.
 */
function encodeBmpEntry(rgba: Uint8ClampedArray, size: number): Buffer {
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0) // biSize
  header.writeInt32LE(size, 4) // biWidth
  header.writeInt32LE(size * 2, 8) // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12) // biPlanes
  header.writeUInt16LE(32, 14) // biBitCount
  header.writeUInt32LE(0, 16) // biCompression = BI_RGB

  const xor = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    const srcRow = (size - 1 - y) * size * 4 // bottom-up
    for (let x = 0; x < size; x++) {
      const s = srcRow + x * 4
      const d = (y * size + x) * 4
      xor[d] = rgba[s + 2] // B
      xor[d + 1] = rgba[s + 1] // G
      xor[d + 2] = rgba[s] // R
      xor[d + 3] = rgba[s + 3] // A
    }
  }

  // 1bpp AND mask, rows padded to a 4-byte boundary. All zero = fully opaque.
  const maskRowBytes = Math.ceil(size / 32) * 4
  const mask = Buffer.alloc(maskRowBytes * size)

  header.writeUInt32LE(xor.length + mask.length, 20) // biSizeImage
  return Buffer.concat([header, xor, mask])
}

function encodeIco(images: { size: number; data: Buffer; png: boolean }[]): Buffer {
  const dir = Buffer.alloc(6)
  dir.writeUInt16LE(0, 0) // reserved
  dir.writeUInt16LE(1, 2) // type: icon
  dir.writeUInt16LE(images.length, 4)

  const entries: Buffer[] = []
  let offset = 6 + images.length * 16

  for (const image of images) {
    const entry = Buffer.alloc(16)
    // 256 is stored as 0: the field is a single byte.
    entry[0] = image.size >= 256 ? 0 : image.size
    entry[1] = image.size >= 256 ? 0 : image.size
    entry[2] = 0 // palette size
    entry[3] = 0 // reserved
    entry.writeUInt16LE(1, 4) // colour planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(image.data.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    offset += image.data.length
  }

  return Buffer.concat([dir, ...entries, ...images.map((i) => i.data)])
}

// --- Entry point ------------------------------------------------------------

function write(path: string, data: Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
  console.log(`  ${path}  ${(data.length / 1024).toFixed(1)} KB`)
}

function main(): void {
  const root = join(__dirname, '..')
  console.log('Generating icons:')

  // Windows reads the size it needs out of the .ico, so supply the whole ladder.
  // PNG compression is only used for the large entries, which is what Windows
  // expects; the smaller ones stay as uncompressed DIBs for compatibility.
  const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  const entries = ICO_SIZES.map((size) => {
    const rgba = render(size)
    return size >= 128
      ? { size, data: encodePng(rgba, size), png: true }
      : { size, data: encodeBmpEntry(rgba, size), png: false }
  })
  write(join(root, 'build', 'icon.ico'), encodeIco(entries))

  // electron-builder wants a 512px PNG for Linux targets.
  write(join(root, 'build', 'icon.png'), encodePng(render(512), 512))

  // A copy for the README and any docs.
  write(join(root, 'docs', 'icon.png'), encodePng(render(256), 256))

  console.log(`\nDone: ${ICO_SIZES.length} sizes in the .ico (${ICO_SIZES.join(', ')}).`)
}

main()
