// PDF pages for the reader: vertical scroll or page by page, pinch zoom that
// stays sharp, trimmed margins, theme colors and tappable links.
import * as pdfjs from '../vendor/pdfjs/pdf.min.js'
import { settings, currentTheme } from './settings.js'

const asset = path => new URL(`../vendor/pdfjs/${path}`, import.meta.url).href
pdfjs.GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.js')

const GAP = 10
const MAX_ZOOM = 6
// iOS drops canvases that are too big, so large pages get a base picture of
// limited size plus a sharp picture of just the part on screen
const MAX_PIXELS = 5_000_000
const clamp = (x, a, b) => Math.max(a, Math.min(b, x))
const JUNK_TITLE = /\.(dvi|tex|pdf|docx?|indd|qxd|ps)$|^untitled|^microsoft word|^[\W\d_]*$/i

export const makePDF = async (data, name) => {
    const task = pdfjs.getDocument({
        data: new Uint8Array(data), verbosity: 0,
        standardFontDataUrl: asset('standard_fonts/'), wasmUrl: asset('wasm/'),
    })
    let doc
    try { doc = await task.promise }
    catch (e) {
        task.destroy()
        throw new Error(e.name === 'PasswordException'
            ? 'This PDF is protected with a password.' : 'This PDF is damaged or can’t be read.', { cause: e })
    }
    const info = await doc.getMetadata().then(m => m.info, () => ({}))
    const title = info.Title?.trim()
    const toItems = list => (list ?? []).map(o => ({
        label: o.title, href: { dest: o.dest }, subitems: o.items?.length ? toItems(o.items) : null }))
    return {
        doc,
        sections: Array(doc.numPages),
        metadata: {
            title: title && title.length > 2 && !JUNK_TITLE.test(title)
                ? title : name.replace(/\.pdf$/i, '').replace(/_+/g, ' ').trim(),
            author: info.Author ?? '',
        },
        toc: toItems(await doc.getOutline().catch(() => null)),
        labels: await doc.getPageLabels().catch(() => null),
        getCover: async () => {
            const page = await doc.getPage(1)
            const { width } = page.getViewport({ scale: 1 })
            const canvas = document.createElement('canvas')
            const viewport = page.getViewport({ scale: 480 / width })
            canvas.width = viewport.width
            canvas.height = viewport.height
            await page.render({ canvas, viewport }).promise
            return new Promise(r => canvas.toBlob(r, 'image/jpeg', .9))
        },
        destroy: () => task.destroy(),
    }
}

// The box around everything printed on a page, in page units
const findContent = async page => {
    const full = page.getViewport({ scale: 1 })
    const scale = 260 / full.width
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    const w = canvas.width = Math.floor(viewport.width)
    const h = canvas.height = Math.floor(viewport.height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    await page.render({ canvas: null, canvasContext: ctx, viewport }).promise
    const { data } = ctx.getImageData(0, 0, w, h)
    canvas.width = 0
    const lum = i => data[i * 4] * .3 + data[i * 4 + 1] * .59 + data[i * 4 + 2] * .11
    // the page color is the middle value of four points near the corners
    const paper = [[3, 3], [w - 4, 3], [3, h - 4], [w - 4, h - 4]]
        .map(([x, y]) => lum(y * w + x)).sort((a, b) => a - b)[2]
    let x0 = w, x1 = -1, y0 = h, y1 = -1
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (Math.abs(lum(y * w + x) - paper) < 28) continue
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
    }
    if (x1 < 0) return null // blank page
    return { x: x0 / scale, y: y0 / scale, r: (x1 + 1) / scale, b: (y1 + 1) / scale }
}
const union = (a, b) => !a ? b : !b ? a : {
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) }

class PDFView extends HTMLElement {
    isPDF = true
    renderer = this
    zoom = 1
    #book; #doc; #n
    #sizes = [] // natural size of each page, once known
    #boxes = [] // printed area of each page, once known
    #trim = null // shared trim for odd and even pages
    #tops = []; #dims = []
    #content; #els = new Map()
    #index = 0 // shown page in page-by-page mode
    #anchor = { page: 0, y: 0, x: 0 }
    #links = new Map()
    #outline = []
    #run = 0; #painting = false
    #slides = null // running page-turn animations
    #calm = 0 // when painting may resume after a pinch, as another often follows
    #quiet = false // whether painting should wait for them
    #dragged = null // how far a swipe had pulled the page when it was let go
    #timer; #resize; #gesture; #closed = false
    #width = 0; #height = 0
    #paged = false // the mode of the current layout, which can lag behind the setting

    async open(book, saved) {
        this.#book = book
        this.#doc = book.doc
        this.#n = book.doc.numPages
        this.#trim = saved?.trim ?? null
        this.#content = document.createElement('div')
        this.#content.className = 'pdf-content'
        this.append(this.#content)
        this.#sizes[0] = await this.#sizeOf(await this.#doc.getPage(1))
        // the first page is often a cover, so take the usual size from inside
        const middle = Math.floor(this.#n / 2)
        this.#sizes[middle] ??= await this.#sizeOf(await this.#doc.getPage(middle + 1))
        this.usual = this.#sizes[middle]
        if (!this.#trim) {
            this.#trim = await this.#measureTrim()
            this.dispatchEvent(new CustomEvent('trim', { detail: this.#trim }))
        }
        this.addEventListener('scroll', () => this.#onScroll(), { passive: true })
        this.addEventListener('touchstart', e => this.#touchStart(e), { passive: false })
        this.addEventListener('touchmove', e => this.#touchMove(e), { passive: false })
        this.addEventListener('touchend', e => this.#touchEnd(e))
        this.addEventListener('touchcancel', e => this.#touchEnd(e))
        this.addEventListener('gesturestart', e => e.preventDefault())
        this.#resize = new ResizeObserver(() => {
            if (this.clientWidth === this.#width && this.clientHeight === this.#height) return
            if (this.#width && this.clientWidth) this.#relayout()
        })
        this.#resize.observe(this)
        this.#resolveOutline()
    }
    async init({ lastLocation }) {
        const at = this.#parse(lastLocation)
        this.zoom = clamp(at?.zoom || 1, 1, MAX_ZOOM)
        this.#layout()
        await this.#jump(at ?? { page: 0, y: 0, x: 0 })
    }
    close() {
        this.#closed = true
        this.#run++
        clearTimeout(this.#timer)
        this.#resize?.disconnect()
        for (const el of this.#els.values()) this.#drop(el)
        this.#els.clear()
    }

    /* what the reader asks about the current position */
    get size() { return this.clientHeight }
    get viewSize() { return this.scrollHeight }
    get start() { return this.scrollTop }
    get end() { return this.scrollTop + this.clientHeight }
    get atEnd() {
        return (!this.#paged || this.#index === this.#n - 1) && this.viewSize - this.end <= 3
    }
    get pageCount() { return this.#n }

    /* ---------- geometry ---------- */

    async #sizeOf(page) {
        const { width, height } = page.getViewport({ scale: 1 })
        return { w: width, h: height }
    }
    async #measureTrim() {
        const sides = [null, null]
        const count = Math.min(12, this.#n)
        for (let k = 0; k < count; k++) {
            // skip the ends of the book, which hold covers and blank pages
            let i = count < 12 ? k : Math.floor(this.#n * (.08 + .84 * k / count))
            if (count === 12 && i % 2 !== k % 2) i++
            const page = await this.#doc.getPage(i + 1)
            const size = this.#sizes[i] = await this.#sizeOf(page)
            if (!this.#isUsual(size)) continue
            this.#boxes[i] = await findContent(page).catch(() => null)
            sides[i % 2] = union(sides[i % 2], this.#boxes[i])
        }
        const [a, b] = [sides[0] ?? sides[1], sides[1] ?? sides[0]]
        if (!a) return []
        // equal widths, so the text keeps one size from page to page
        const width = Math.max(a.r - a.x, b.r - b.x)
        return [a, b].map(s => {
            const grow = (width - (s.r - s.x)) / 2
            return { ...s, x: s.x - grow, r: s.r + grow }
        })
    }
    #isUsual(size) {
        return Math.abs(size.w - this.usual.w) < 3 && Math.abs(size.h - this.usual.h) < 3
    }
    // the part of page `i` to show; never cuts off anything known to be printed
    #crop(i) {
        const { w, h } = this.#sizes[i] ?? this.usual
        const box = this.#boxes[i]
        const trim = this.#isUsual({ w, h }) ? this.#trim[i % 2] : box
        if (!settings.pdfCrop || !trim) return { x: 0, y: 0, w, h }
        const u = union(trim, box)
        const pad = w * .014
        const x = Math.max(0, u.x - pad), y = Math.max(0, u.y - pad)
        return { x, y, w: Math.min(w, u.r + pad) - x, h: Math.min(h, u.b + pad) - y }
    }
    #layout() {
        const W = this.#width = this.clientWidth, H = this.#height = this.clientHeight
        const paged = this.#paged = settings.pdfFlow === 'paginated'
        let top = 0
        for (let i = 0; i < this.#n; i++) {
            const c = this.#crop(i)
            // a whole page upright, but full width when the phone is on its side
            const fit = paged && H > W ? Math.min(W / c.w, H / c.h) : W / c.w
            const s = fit * this.zoom
            this.#dims[i] = { c, s, w: c.w * s, h: c.h * s }
            this.#tops[i] = paged ? 0 : top
            top += this.#dims[i].h + GAP
        }
        const shown = this.#dims[this.#index]
        const width = Math.max(W, paged ? shown.w : W * this.zoom)
        const height = paged ? Math.max(H, shown.h) : Math.max(H, top - GAP)
        this.#content.style.width = `${width}px`
        this.#content.style.height = `${height}px`
        if (paged) this.#tops[this.#index] = Math.max(0, (H - shown.h) / 2)
        for (const [i, el] of this.#els) this.#place(i, el)
    }
    #left(i) {
        return Math.max(0, (Math.max(this.#width, this.#paged ? 0 : this.#width * this.zoom) - this.#dims[i].w) / 2)
    }
    #place(i, el) {
        const d = this.#dims[i]
        el.style.cssText = `left:${this.#left(i)}px;top:${this.#tops[i]}px;width:${d.w}px;height:${d.h}px`
    }
    #pageAt(y) {
        if (this.#paged) return this.#index
        let a = 0, b = this.#n - 1
        while (a < b) {
            const m = (a + b + 1) >> 1
            if (this.#tops[m] <= y) a = m
            else b = m - 1
        }
        return a
    }
    // a point on screen, as a spot on a page that survives any layout change
    #spot(cx, cy) {
        const y = this.scrollTop + cy, x = this.scrollLeft + cx
        const page = this.#pageAt(y)
        const { s, c } = this.#dims[page]
        return { page, px: c.x + (x - this.#left(page)) / s, py: c.y + (y - this.#tops[page]) / s }
    }
    // The top left of the screen, measured from the page in the middle of it.
    // Unlike the page at the very top, that one stays put when the trimmed
    // height of an earlier page becomes known.
    #hold() {
        const page = this.#pageAt((this.start + this.end) / 2)
        const { s, c } = this.#dims[page]
        return { page, px: c.x + (this.scrollLeft - this.#left(page)) / s, py: c.y + (this.start - this.#tops[page]) / s }
    }
    #pin({ page, px, py }, cx, cy) {
        const { s, c } = this.#dims[page]
        const top = this.#tops[page] + (py - c.y) * s - cy
        const left = this.#left(page) + (px - c.x) * s - cx
        if (Math.abs(this.scrollTop - top) > .5) this.scrollTop = top
        if (Math.abs(this.scrollLeft - left) > .5) this.scrollLeft = left
    }
    #relayout() {
        const spot = this.#hold()
        this.#layout()
        this.#pin(spot, 0, 0)
        this.#update()
        this.#report()
    }

    /* ---------- painting ---------- */

    #onScroll() {
        if (this.#gesture?.pinch) return
        this.#update()
        clearTimeout(this.#timer)
        this.#timer = setTimeout(() => { this.#report(); this.#update(true) }, 140)
    }
    #wanted() {
        if (this.#paged) return [this.#index, this.#index + 1, this.#index - 1]
            .filter(i => i >= 0 && i < this.#n)
        const first = this.#pageAt(this.start - this.size * .4)
        const last = this.#pageAt(this.end + this.size * .8)
        const now = this.#pageAt((this.start + this.end) / 2)
        return Array.from({ length: last - first + 1 }, (_, k) => first + k)
            .sort((a, b) => Math.abs(a - now) - Math.abs(b - now))
    }
    #drop(el) {
        // zero size hands the memory back straight away on iOS
        for (const c of el.querySelectorAll('canvas')) c.width = c.height = 0
        el.remove()
    }
    #update(settled = false) {
        if (this.#closed || !this.#width) return
        const wanted = this.#wanted()
        for (const [i, el] of this.#els) if (!wanted.includes(i)) {
            this.#drop(el)
            this.#els.delete(i)
        }
        for (const i of wanted) {
            let el = this.#els.get(i)
            if (!el) {
                el = document.createElement('div')
                el.className = 'pdf-page'
                this.#els.set(i, el)
                this.#content.append(el)
                this.#place(i, el)
            }
            el.hidden = this.#paged && i !== this.#index
        }
        this.settled = settled
        this.#paint()
    }
    #key(i) {
        const t = settings.pdfTheme ? currentTheme() : { bg: '#ffffff', fg: '#000000' }
        const { c, s } = this.#dims[i]
        return { t, id: [s, c.x, c.y, c.w, c.h, t.bg, t.fg].join() }
    }
    // Resolves once nothing is moving. Painting shares the main thread with
    // touch handling, so doing both at once is what makes a pinch stutter.
    async #still() {
        const moving = () => {
            const g = this.#gesture
            // a gesture that has gone quiet never blocks painting, even if its end was missed
            return (g?.pinch || g?.swipe) && performance.now() - g.last < 300
                || this.#slides && this.#quiet || performance.now() < this.#calm
        }
        while (!this.#closed && moving())
            await new Promise(r => setTimeout(r, 40))
    }
    async #paint() {
        if (this.#painting) { this.again = true; return }
        this.#painting = true
        try {
            do {
                this.again = false
                for (const i of this.#wanted()) {
                    if (this.#closed || this.again) break
                    await this.#paintPage(i).catch(e => {
                        if (e.name === 'RenderingCancelledException') this.again = true
                        else if (!this.#closed) { console.warn(`Page ${i + 1}`, e); this.#els.get(i)?.setAttribute('data-failed', '') }
                    })
                }
                if (this.#closed || this.again) continue
                if (this.settled) for (const [i] of this.#els) {
                    if (this.again) break
                    await this.#paintDetail(i).catch(e => {
                        if (e.name === 'RenderingCancelledException') this.again = true
                        else console.warn(e)
                    })
                }
            } while (this.again && !this.#closed)
        } finally { this.#painting = false }
    }
    async #learn(i, page) {
        const before = this.#dims[i]
        this.#sizes[i] ??= await this.#sizeOf(page)
        if (settings.pdfCrop && this.#boxes[i] === undefined) {
            await this.#still()
            this.#boxes[i] = await findContent(page).catch(() => null)
        }
        if (!this.#links.has(i)) {
            this.#links.set(i, [])
            page.getAnnotations().then(list => this.#links.set(i, list
                .filter(a => a.subtype === 'Link' && (a.dest || a.url))
                .map(a => {
                    const v = page.getViewport({ scale: 1 })
                    const [x1, y1] = v.convertToViewportPoint(a.rect[0], a.rect[1])
                    const [x2, y2] = v.convertToViewportPoint(a.rect[2], a.rect[3])
                    return { dest: a.dest, url: a.url, x: Math.min(x1, x2), y: Math.min(y1, y2),
                        r: Math.max(x1, x2), b: Math.max(y1, y2) }
                })), () => {}).catch(e => console.warn(e))
        }
        const c = this.#crop(i), o = before.c
        if (Math.abs(c.w - o.w) + Math.abs(c.h - o.h) + Math.abs(c.x - o.x) + Math.abs(c.y - o.y) < .5) return
        if (this.#gesture || this.#slides) return // settle it once the page is still
        const spot = this.#hold()
        this.#layout()
        this.#pin(spot, 0, 0)
    }
    async #paintPage(i) {
        const el = this.#els.get(i)
        if (!el) return
        if (el.dataset.key === this.#key(i).id) return
        const page = await this.#doc.getPage(i + 1)
        await this.#learn(i, page)
        await this.#still()
        const { t, id } = this.#key(i)
        if (this.#closed || this.#els.get(i) !== el || el.dataset.key === id) return
        const wanted = () => this.#els.get(i) === el && this.#key(i).id === id
        const { c, s, w, h } = this.#dims[i]
        const ratio = Math.min(devicePixelRatio || 1, 3, Math.sqrt(MAX_PIXELS / (w * h)))
        const canvas = await this.#render(page, c, s, { x: 0, y: 0, w, h }, ratio, t, wanted)
        if (this.#closed || this.#els.get(i) !== el) { canvas.width = 0; return }
        for (const old of el.querySelectorAll('canvas')) { old.width = 0; old.remove() }
        el.append(canvas)
        el.dataset.key = id
        el.dataset.ratio = ratio
        delete el.dataset.region
    }
    // a sharp picture of the visible part, for zoomed pages
    async #paintDetail(i) {
        const el = this.#els.get(i)
        const full = Math.min(devicePixelRatio || 1, 3)
        await this.#still()
        const { t, id } = this.#key(i)
        const wanted = () => this.#els.get(i) === el && el.dataset.key === id && this.#key(i).id === id
        if (!el || el.hidden || el.dataset.key !== id || +el.dataset.ratio >= full * .95) return
        const { c, s, w, h } = this.#dims[i]
        const x = Math.max(0, this.scrollLeft - this.#left(i)), y = Math.max(0, this.start - this.#tops[i])
        const region = { x, y,
            w: Math.min(w, this.scrollLeft - this.#left(i) + this.#width) - x,
            h: Math.min(h, this.end - this.#tops[i]) - y }
        const key = [region.x, region.y, region.w, region.h].map(Math.round).join()
        if (region.w < 2 || region.h < 2 || el.dataset.region === key) return
        const canvas = await this.#render(await this.#doc.getPage(i + 1), c, s, region, full, t, wanted)
        if (this.#closed || !wanted()) { canvas.width = 0; return }
        canvas.className = 'detail'
        // in shares of the page, so it stretches together with the picture beneath
        const part = (v, all) => `${v / all * 100}%`
        canvas.style.cssText = `left:${part(region.x, w)};top:${part(region.y, h)};width:${part(region.w, w)};height:${part(region.h, h)}`
        const old = el.querySelector('.detail')
        el.append(canvas)
        if (old) { old.width = 0; old.remove() }
        el.dataset.region = key
    }
    async #render(page, crop, scale, region, ratio, theme, wanted) {
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(region.w * ratio))
        canvas.height = Math.max(1, Math.round(region.h * ratio))
        const viewport = page.getViewport({ scale: scale * ratio,
            offsetX: -(crop.x * scale + region.x) * ratio, offsetY: -(crop.y * scale + region.y) * ratio })
        const task = page.render({ canvas, viewport })
        // pdf.js works in short bursts; hold the next one while the page moves
        // and drop it if the zoom it was for is already gone
        task.onContinue = go => { this.#still().then(() => wanted() ? go() : task.cancel()) }
        try { await task.promise }
        catch (e) { canvas.width = 0; throw e }
        if (theme.bg !== '#ffffff' || theme.fg !== '#000000') tint(canvas, theme)
        return canvas
    }

    /* ---------- moving ---------- */

    #parse(text) {
        const m = /^pdf:(\d+):([-\d.]+):([-\d.]+):([\d.]+)$/.exec(text ?? '')
        return m && { page: clamp(+m[1], 0, this.#n - 1), py: +m[2], px: +m[3], zoom: +m[4] }
    }
    async #jump({ page, py, px }) {
        this.#index = page
        this.#layout()
        const { c } = this.#dims[page]
        this.#pin({ page, py: py ?? c.y, px: px ?? c.x + (this.scrollLeft - this.#left(page)) / this.#dims[page].s }, 0, 0)
        this.#update(true)
        this.#report()
    }
    async #resolve(dest) {
        if (typeof dest === 'string') dest = await this.#doc.getDestination(dest)
        if (!Array.isArray(dest)) return null
        const [ref, kind, ...args] = dest
        const page = typeof ref === 'number' ? ref : await this.#doc.getPageIndex(ref)
        const y = kind?.name === 'XYZ' ? args[1] : ['FitH', 'FitBH'].includes(kind?.name) ? args[0]
            : kind?.name === 'FitR' ? args[3] : null
        if (y == null) return { page }
        const p = await this.#doc.getPage(page + 1)
        const py = p.getViewport({ scale: 1 }).convertToViewportPoint(0, y)[1]
        return { page, py: Math.max(0, py - 14) }
    }
    async goTo(target) {
        const to = typeof target === 'string' ? this.#parse(target)
            : target.dest ? await this.#resolve(target.dest).catch(() => null) : target
        if (to && !this.#closed) await this.#jump(to)
        return !!to
    }
    goToFraction(f) { return this.#jump({ page: clamp(Math.floor(f * this.#n), 0, this.#n - 1) }) }
    // accepts a printed page number ("xii", "214") or, failing that, a position
    pageFromLabel(text) {
        const label = text.trim().toLowerCase()
        const i = this.#book.labels?.findIndex(l => l.toLowerCase() === label) ?? -1
        if (i >= 0) return i
        const n = parseInt(label, 10)
        return n >= 1 && n <= this.#n ? n - 1 : -1
    }
    next() { return this.#turn(1) }
    prev() { return this.#turn(-1) }
    async #turn(dir) {
        // finish the part of the page that is off screen first
        const room = dir > 0 ? this.viewSize - this.end : this.start
        const from = this.#dragged
        this.#dragged = null
        // a sideways swipe always means the next page
        if (!this.#paged || room > 6 && from == null) {
            if (room < 1) return
            const top = this.start + dir * Math.min(room, this.size * .88)
            const smooth = settings.turn === 'slide' && !matchMedia('(prefers-reduced-motion: reduce)').matches
            this.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' })
            if (smooth) await new Promise(r => setTimeout(r, 260))
            return
        }
        const to = this.#index + dir
        if (to < 0 || to >= this.#n) return
        if (this.#slidesOn()) await this.#slide(dir, from ?? 0)
        if (this.#closed) return
        const left = this.scrollLeft
        this.#index = to
        this.#layout()
        this.scrollTop = dir > 0 ? 0 : this.scrollHeight
        this.scrollLeft = left
        this.#update(true)
        this.#report()
    }
    #slidesOn() {
        return settings.turn === 'slide' && !matchMedia('(prefers-reduced-motion: reduce)').matches
    }
    // put the neighbouring page where it will end up, ready to slide in
    #neighbour(dir) {
        const el = this.#els.get(this.#index + dir)
        if (!el) return null
        const H = this.#height, { h } = this.#dims[this.#index + dir]
        const top = h <= H ? (H - h) / 2 : dir > 0 ? 0 : H - h
        el.style.top = `${this.scrollTop + top}px`
        el.style.left = `${this.#left(this.#index + dir)}px`
        el.hidden = false
        return el
    }
    #drag(dx) {
        const dir = dx < 0 ? 1 : -1
        const current = this.#els.get(this.#index)
        const other = this.#els.get(this.#index - dir)
        if (other) { other.hidden = true; other.style.transform = '' }
        const next = this.#neighbour(dir)
        // the first and last page only give a little
        if (current) current.style.transform = `translateX(${next ? dx : dx * .25}px)`
        if (next) next.style.transform = `translateX(${dx + dir * (this.#width + GAP)}px)`
    }
    async #slide(dir, from, back = false) {
        const W = this.#width + GAP
        const current = this.#els.get(this.#index), next = this.#neighbour(dir)
        const run = (el, a, b) => el?.animate(
            [{ transform: `translateX(${a}px)` }, { transform: `translateX(${b}px)` }],
            { duration: back ? 160 : Math.max(110, 240 * (1 - Math.abs(from) / W)), easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'forwards' })
        // a page that isn't painted yet can't wait for the movement to end
        this.#quiet = back || !!next?.dataset.key
        const slides = this.#slides = (back
            ? [run(current, next ? from : from * .25, 0), run(next, from + dir * W, dir * W)]
            : [run(current, from, -dir * W), run(next, from + dir * W, 0)]).filter(Boolean)
        await Promise.all(slides.map(a => a.finished)).catch(() => {})
        for (const a of slides) a.cancel()
        for (const el of [current, next]) if (el) el.style.transform = ''
        if (back && next) next.hidden = true
        if (this.#slides === slides) this.#slides = null
    }
    #report() {
        if (this.#closed || !this.#width) return
        const { page, py } = this.#spot(0, 0)
        const at = this.#hold()
        const now = this.#pageAt((this.start + this.end) / 2)
        const { c } = this.#dims[page]
        const within = clamp((py - c.y) / c.h, 0, 1)
        const label = this.#book.labels?.[now]
        this.dispatchEvent(new CustomEvent('relocate', { detail: {
            cfi: `pdf:${at.page}:${at.py.toFixed(1)}:${at.px.toFixed(1)}:${this.zoom.toFixed(3)}`,
            fraction: this.atEnd ? 1 : Math.min(.998, (page + within) / this.#n),
            tocItem: this.#outline.findLast(o => o.page <= now)?.item,
            pageText: label && label !== String(now + 1)
                ? `Page ${label} (${now + 1} of ${this.#n})` : `Page ${now + 1} of ${this.#n}`,
        } }))
    }
    async #resolveOutline() {
        const flat = []
        const walk = list => { for (const item of list) { flat.push(item); if (item.subitems) walk(item.subitems) } }
        walk(this.#book.toc)
        const found = []
        for (const item of flat) {
            if (this.#closed) return
            try {
                let dest = item.href.dest
                if (typeof dest === 'string') dest = await this.#doc.getDestination(dest)
                if (!dest) continue
                const page = typeof dest[0] === 'number' ? dest[0] : await this.#doc.getPageIndex(dest[0])
                found.push({ item, page })
            } catch { /* a contents entry that points nowhere */ }
        }
        this.#outline = found.sort((a, b) => a.page - b.page)
        if (this.#width) this.#report()
    }

    configure() {
        if (!this.#width) return
        const spot = this.#hold()
        this.#index = spot.page
        this.#layout()
        this.#pin(spot, 0, 0)
        this.#update(true)
        this.#report()
    }

    /* ---------- touch ---------- */

    linkAt(clientX, clientY) {
        const r = this.getBoundingClientRect()
        const { page, px, py } = this.#spot(clientX - r.left, clientY - r.top)
        const slop = 5 / this.#dims[page].s
        return this.#links.get(page)?.find(l =>
            px >= l.x - slop && px <= l.r + slop && py >= l.y - slop && py <= l.b + slop)
    }
    zoomTo(zoom, clientX, clientY) {
        const r = this.getBoundingClientRect()
        const cx = clientX - r.left, cy = clientY - r.top
        const spot = this.#spot(cx, cy)
        this.#settle(zoom, spot, cx, cy)
    }
    // Take on a new zoom, gliding there from whatever is on screen right now.
    // The page may be past a limit or an edge when the fingers lift; it eases
    // back instead of jumping.
    async #settle(zoom, spot, cx, cy) {
        const rect = () => this.#els.get(spot.page)?.getBoundingClientRect()
        const before = rect()
        this.style.overflow = ''
        for (const el of this.#els.values()) el.style.transform = ''
        this.zoom = clamp(zoom, 1, MAX_ZOOM)
        this.#layout()
        this.#pin(spot, cx, cy)
        this.#update()
        const after = rect()
        if (before?.width && after?.width && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            const box = this.#content.getBoundingClientRect()
            const k = before.width / after.width
            const x = before.left - box.left - (after.left - box.left) * k
            const y = before.top - box.top - (after.top - box.top) * k
            if (Math.abs(k - 1) > .002 || Math.abs(before.left - after.left) + Math.abs(before.top - after.top) > 1) {
                this.#quiet = true
                const slides = this.#slides = [...this.#els].filter(([, el]) => !el.hidden).map(([i, el]) => {
                    el.style.transformOrigin = '0 0'
                    return el.animate([{ transform: this.#moved(i, k, x, y) }, { transform: this.#moved(i, 1, 0, 0) }],
                        { duration: 300, easing: 'cubic-bezier(.22,.8,.3,1)' })
                })
                await Promise.all(slides.map(a => a.finished)).catch(() => {})
                if (this.#slides === slides) this.#slides = null
            }
        }
        if (this.#closed || this.#gesture?.pinch) return
        this.#update(true)
        this.#report()
    }
    toggleZoom(x, y) { this.zoomTo(this.zoom > 1.05 ? 1 : 2, x, y) }
    #touchStart(e) {
        // a new touch lets a page that is still sliding land at once
        for (const a of this.#slides ?? []) a.finish()
        if (e.touches.length === 2) {
            e.preventDefault()
            if (this.#gesture?.swipe) this.#slide(this.#gesture.dx < 0 ? 1 : -1, 0, true)
            // stops the page from also scrolling on its own under the fingers
            this.style.overflow = 'hidden'
            const [a, b] = e.touches
            const r = this.getBoundingClientRect()
            const x = (a.clientX + b.clientX) / 2 - r.left, y = (a.clientY + b.clientY) / 2 - r.top
            this.#gesture = { pinch: true, last: performance.now(), x, y, k: 1, dx: 0, dy: 0, spot: this.#spot(x, y),
                distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
                left: r.left, top: r.top, sx: this.scrollLeft, sy: this.scrollTop }
        } else if (e.touches.length === 1) {
            // a leftover pinch means its end never reached us
            if (this.#gesture?.pinch) this.#release(this.#gesture)
            const t = e.touches[0]
            this.#gesture = !this.#paged ? null : { x: t.clientX, y: t.clientY, dx: 0, time: e.timeStamp,
                atLeft: this.scrollLeft <= 1, atRight: this.scrollWidth - this.scrollLeft - this.clientWidth <= 1 }
        }
    }
    #touchMove(e) {
        const g = this.#gesture
        if (!g) return
        g.last = performance.now()
        if (g.pinch) {
            if (e.cancelable) e.preventDefault()
            if (e.touches.length < 2) return
            const [a, b] = e.touches
            // past either limit the page keeps following, but with growing resistance
            const z = this.zoom * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / g.distance
            g.k = (z < 1 ? 1 - .22 * (1 - Math.exp(-1.6 * (1 - z)))
                : z > MAX_ZOOM ? MAX_ZOOM * (1 + .2 * (1 - Math.exp(-(z / MAX_ZOOM - 1)))) : z) / this.zoom
            g.dx = (a.clientX + b.clientX) / 2 - g.left - g.x
            g.dy = (a.clientY + b.clientY) / 2 - g.top - g.y
            // several touch events can arrive for one frame
            g.frame ??= requestAnimationFrame(() => { g.frame = null; if (this.#gesture === g) this.#follow(g) })
            return
        }
        const t = e.touches[0]
        const dx = t.clientX - g.x, dy = t.clientY - g.y
        g.swipe ??= Math.hypot(dx, dy) < 10 ? undefined
            : Math.abs(dx) > Math.abs(dy) * 1.3 && (dx > 0 ? g.atLeft : g.atRight)
        if (!g.swipe) return
        if (e.cancelable) e.preventDefault()
        g.dx = dx
        if (this.#slidesOn()) this.#drag(dx)
    }
    #follow(g) {
        // the point between the fingers stays between the fingers, even if the
        // page was still scrolling when they landed
        const x = this.scrollLeft + g.x + g.dx - g.k * (g.sx + g.x)
        const y = this.scrollTop + g.y + g.dy - g.k * (g.sy + g.y)
        for (const [i, el] of this.#els) {
            el.style.transformOrigin = '0 0'
            el.style.transform = this.#moved(i, g.k, x, y)
        }
    }
    // the transform that scales the whole book by k and shifts it, for one page
    #moved(i, k, x, y) {
        return `translate(${x + (k - 1) * this.#left(i)}px,${y + (k - 1) * this.#tops[i]}px) scale(${k})`
    }
    #release(g) {
        this.#gesture = null
        this.#calm = performance.now() + 180
        cancelAnimationFrame(g.frame)
        this.#follow(g)
        const zoom = this.zoom * g.k
        this.#settle(zoom < 1.04 ? 1 : zoom, g.spot, g.x + g.dx, g.y + g.dy)
    }
    #touchEnd(e) {
        const g = this.#gesture
        if (!g || (g.pinch && e.touches.length > 1)) return
        this.#gesture = null
        if (g.pinch) {
            this.#release(g)
        } else if (g.swipe && e.type === 'touchend') {
            const dir = g.dx < 0 ? 1 : -1
            const fast = Math.abs(g.dx) / (e.timeStamp - g.time) > .3
            const exists = this.#index + dir >= 0 && this.#index + dir < this.#n
            if (exists && (Math.abs(g.dx) > this.#width * .28 || fast && Math.abs(g.dx) > 20)) {
                this.#dragged = g.dx
                this.dispatchEvent(new CustomEvent('swipe', { detail: dir }))
            } else if (this.#slidesOn()) this.#slide(dir, g.dx, true)
        } else if (g.swipe && this.#slidesOn()) this.#slide(g.dx < 0 ? 1 : -1, g.dx, true)
    }
}

// Maps white paper to the theme's page color and black ink to its text color.
// Done with blending, because Safari can't filter a canvas.
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const tint = (canvas, { bg, fg }) => {
    const ctx = canvas.getContext('2d')
    const fill = (mode, color) => {
        ctx.globalCompositeOperation = mode
        ctx.fillStyle = `rgb(${color.join()})`
        ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    const [b, f] = [rgb(bg), rgb(fg)]
    ctx.save()
    ctx.resetTransform()
    ctx.globalAlpha = 1
    const dark = b[0] + b[1] + b[2] < f[0] + f[1] + f[2]
    if (dark) fill('difference', [255, 255, 255])
    const [from, to] = dark ? [b, f] : [f, b]
    fill('multiply', to.map((v, i) => Math.max(0, v - from[i])))
    fill('lighter', from)
    ctx.restore()
}

customElements.define('folio-pdf', PDFView)
