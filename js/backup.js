// A backup is an ordinary zip: the books in it can be opened anywhere, and
// folio-backup.json holds places, bookmarks, highlights and settings.
import * as store from './store.js'
import { settings, set, DEFAULTS } from './settings.js'
import { cleanMarks } from './marks.js'

const table = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1
    return n
})
const crc32 = bytes => {
    let c = -1
    for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 255] ^ c >>> 8
    return ~c >>> 0
}

// Books are already compressed, so the zip just stores them
const makeZip = () => {
    const parts = [], directory = []
    let offset = 0, count = 0
    const now = new Date()
    const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1
    const date = now.getFullYear() - 1980 << 9 | now.getMonth() + 1 << 5 | now.getDate()
    const header = (signature, size, fill) => {
        const v = new DataView(new ArrayBuffer(size))
        v.setUint32(0, signature, true)
        fill((at, value) => v.setUint16(at, value, true), (at, value) => v.setUint32(at, value, true))
        return v.buffer
    }
    return {
        add(name, bytes) {
            const path = new TextEncoder().encode(name)
            const crc = crc32(bytes), at = offset
            if (offset + bytes.length > 0xfff00000) throw new Error('The backup would be over 4 GB. Back up places and notes only.')
            const common = (u16, u32, o) => {
                u16(o, 20); u16(o + 2, 0x800); u16(o + 6, time); u16(o + 8, date)
                u32(o + 10, crc); u32(o + 14, bytes.length); u32(o + 18, bytes.length); u16(o + 22, path.length)
            }
            // a Blob keeps the data out of the app's own memory
            parts.push(header(0x04034b50, 30, (a, b) => common(a, b, 4)), path, new Blob([bytes]))
            directory.push(header(0x02014b50, 46, (a, b) => { a(4, 20); common(a, b, 6); b(42, at) }), path)
            offset += 30 + path.length + bytes.length
            count++
        },
        finish() {
            const size = directory.reduce((n, p) => n + p.byteLength, 0)
            return new Blob([...parts, ...directory, header(0x06054b50, 22, (a, b) => {
                a(8, count); a(10, count); b(12, size); b(16, offset)
            })], { type: 'application/zip' })
        },
    }
}

export const create = async (withBooks, progress) => {
    const zip = makeZip()
    const books = await store.listBooks()
    const list = []
    for (const [i, book] of books.entries()) {
        const entry = { ...book }
        if (withBooks) {
            progress(`Backing up ${i + 1} of ${books.length}…`)
            const name = book.title.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim().slice(0, 80) || 'Book'
            const file = await store.getFile(book.id)
            if (file) zip.add(entry.file = `books/${name} (${book.id.slice(0, 6)}).${book.format}`, new Uint8Array(file))
            const cover = await store.getCover(book.id)
            if (cover) zip.add(entry.cover = `covers/${book.id}.jpg`, new Uint8Array(cover.data))
        }
        list.push(entry)
    }
    zip.add('folio-backup.json', new TextEncoder().encode(JSON.stringify(
        { app: 'folio', version: 1, created: Date.now(), settings, books: list }, null, 1)))
    const day = new Date().toLocaleDateString('sv')
    return new File([zip.finish()], `Folio ${withBooks ? 'backup' : 'notes'} ${day}.zip`, { type: 'application/zip' })
}

export const save = async file => {
    if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return }
        catch (e) { if (e.name === 'AbortError') return; console.warn(e) }
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(file)
    a.download = file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

const string = (x, max = 500) => typeof x === 'string' ? x.slice(0, max) : ''
const number = x => Number.isFinite(x) ? x : 0
const cleanBook = b => ({
    id: b.id, format: b.format, name: string(b.name), size: number(b.size), added: number(b.added), opened: number(b.opened),
    title: string(b.title) || 'Untitled', author: string(b.author), hasCover: false,
    progress: Math.min(1, Math.max(0, number(b.progress))), cfi: string(b.cfi, 5000) || null, chapter: string(b.chapter),
    finished: b.finished === true, marks: cleanMarks(b.marks),
})
const cleanSettings = s => Object.fromEntries(Object.entries(DEFAULTS).flatMap(([k, d]) => {
    const v = s?.[k]
    if (k === 'custom') return /^#[\da-f]{6}$/i.test(v?.bg) && /^#[\da-f]{6}$/i.test(v?.fg) ? [[k, { bg: v.bg, fg: v.fg }]] : []
    return typeof v === typeof d && (typeof v !== 'number' || Number.isFinite(v)) ? [[k, v]] : []
}))
const hashId = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)).slice(0, 16),
    b => b.toString(16).padStart(2, '0')).join('')

// Only ever adds: books already here keep their marks and the newer place
export const restore = async (file, progress) => {
    const { ZipReader, BlobReader, BlobWriter, TextWriter, configure } = await import('../vendor/foliate-js/vendor/zip.js')
    configure({ useWebWorkers: false })
    let entries, data
    try {
        entries = new Map((await new ZipReader(new BlobReader(file)).getEntries()).map(e => [e.filename, e]))
        data = JSON.parse(await entries.get('folio-backup.json').getData(new TextWriter()))
        if (data.app !== 'folio' || !Array.isArray(data.books)) throw new Error('Not a Folio backup')
    } catch (e) { throw new Error('That file isn’t a Folio backup.', { cause: e }) }
    const read = async name => entries.has(name)
        ? (await entries.get(name).getData(new BlobWriter())).arrayBuffer() : null

    const fresh = !(await store.listBooks()).length
    const result = { added: 0, updated: 0, missing: 0 }
    for (const [i, raw] of data.books.entries()) {
        if (!/^[\da-f]{32}$/.test(raw?.id) || !['epub', 'pdf', 'txt'].includes(raw.format)) continue
        progress(`Restoring ${i + 1} of ${data.books.length}…`)
        const book = cleanBook(raw)
        const here = await store.getBook(book.id)
        if (here) {
            const marks = new Map((here.marks ?? []).map(m => [m.id, m]))
            for (const m of book.marks) if (!marks.has(m.id) || marks.get(m.id).edited < m.edited) marks.set(m.id, m)
            const newer = book.opened > here.opened
                ? { opened: book.opened, progress: book.progress, cfi: book.cfi, chapter: book.chapter, finished: book.finished } : {}
            await store.updateBook(book.id, { ...newer, marks: [...marks.values()] })
            result.updated++
            continue
        }
        const bytes = await read(raw.file)
        if (!bytes) { result.missing++; continue }
        if (await hashId(bytes) !== book.id) throw new Error(`“${book.title}” is damaged in this backup.`)
        const cover = await read(raw.cover)
        await store.addBook({ ...book, hasCover: !!cover }, bytes, cover && { type: 'image/jpeg', data: cover })
        result.added++
    }
    // settings only move to a device that is starting out
    if (fresh && result.added) set(cleanSettings(data.settings))
    return result
}
