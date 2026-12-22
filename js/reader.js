import { $, el, toast, percent, minutes } from './ui.js'
import * as store from './store.js'
import { settings, set, onChange, currentTheme, bookCSS, loadFontCSS } from './settings.js'
import { parse } from './library.js'
import '../vendor/foliate-js/view.js'

const reader = $('reader')
const stage = $('stage')
const FOOTERS = ['chapter', 'time', 'percent', 'none']

let view, book, bookId, location_, returnTo, onExit
const isPDF = () => !!view?.isPDF
export const kind = () => isPDF() ? 'pdf' : 'text'
const flow = () => isPDF() ? settings.pdfFlow : settings.flow
let opening = 0
let styleId = 0

/* ---------- appearance ---------- */

export const paintPage = () => {
    const t = currentTheme()
    reader.style.setProperty('--page', t.bg)
    reader.style.setProperty('--page-ink', t.fg)
    const inReader = !reader.hidden
    const ui = getComputedStyle(document.documentElement).getPropertyValue(
        inReader && reader.classList.contains('bars') ? '--card' : '--bg').trim()
    document.querySelector('meta[name=theme-color]').content =
        inReader && !reader.classList.contains('bars') ? t.bg : ui
    document.body.style.background = inReader ? t.bg : ''
}

const applyStyle = async () => {
    if (!view?.renderer) return
    if (isPDF()) return view.configure()
    const id = ++styleId
    const target = view
    const faces = await loadFontCSS(settings.font)
    if (id !== styleId || target !== view) return
    view.renderer.setStyles?.(bookCSS(faces))
}

const applyLayout = () => {
    const r = view?.renderer
    if (!r) return
    if (isPDF()) return view.configure()
    r.toggleAttribute('animated', settings.turn === 'slide'
        && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    const attrs = {
        flow: settings.flow, gap: `${settings.margin}%`, margin: `${settings.vmargin}px`,
        'max-column-count': settings.columns ? 2 : 1,
        'max-inline-size': settings.columns ? '640px' : '900px',
    }
    for (const [k, v] of Object.entries(attrs))
        if (r.getAttribute(k) !== String(v)) r.setAttribute(k, v)
}

onChange(patch => {
    paintPage()
    if (!view) return
    const keys = Object.keys(patch)
    if (keys.some(k => ['flow', 'margin', 'vmargin', 'columns', 'turn', 'pdfFlow', 'pdfCrop', 'pdfTheme'].includes(k))) {
        applyLayout()
        updateRunning()
    }
    else if (keys.includes('footer')) updateRunning()
    else if (keys.includes('awake')) keepAwake()
    else if (!keys.every(k => ['zones', 'sort'].includes(k))) applyStyle()
})

/* ---------- turning pages ---------- */

let turning = false, queued = 0
const turn = async dir => {
    if (!view) return
    if (turning) { queued = Math.max(-5, Math.min(5, queued + dir)); return }
    turning = true
    const v = view
    try {
        // in scrolled mode keep a little of the previous screen in sight
        const distance = flow() === 'scrolled' ? v.renderer.size * .88 : undefined
        const go = () => dir > 0 ? v.next(distance) : v.prev(distance)
        if (settings.turn === 'fade' && flow() === 'paginated') {
            stage.classList.add('fade')
            await new Promise(r => setTimeout(r, 110))
            await go()
        } else await go()
    } finally {
        stage.classList.remove('fade')
        turning = false
    }
    if (queued && v === view) {
        const next = Math.sign(queued)
        queued -= next
        turn(next)
    } else queued = 0
}

export const showBars = on => {
    reader.classList.toggle('bars', on)
    $('bar-top').inert = $('bar-bottom').inert = !on
    paintPage()
}
const barsShown = () => reader.classList.contains('bars')

let middleTap = 0
const tap = (x, y) => {
    if (barsShown()) return showBars(false)
    if (isPDF()) {
        const link = view.linkAt(x, y)
        if (link?.dest) {
            rememberPlace()
            view.goTo(link)
            return
        }
        if (/^https?:/i.test(link?.url ?? '')) return window.open(link.url, '_blank', 'noopener')
    }
    const f = x / innerWidth
    const zones = {
        standard: f < .3 ? -1 : f > .7 ? 1 : 0,
        // either thumb moves forward; only the far left edge goes back
        onehand: f < .16 ? -1 : f < .36 || f > .64 ? 1 : 0,
        off: 0,
    }[settings.zones] ?? 0
    if (zones) turn(zones)
    // in a PDF a double tap in the middle zooms, so wait to see if one follows
    else if (isPDF()) {
        clearTimeout(middleTap)
        if (middleTap) { middleTap = 0; view.toggleZoom(x, y) }
        else middleTap = setTimeout(() => { middleTap = 0; if (view) showBars(true) }, 260)
    }
    else showBars(true)
}

// Taps are read from touch events, because iOS does not reliably send clicks
// for plain text. Mouse clicks still work for use on a computer.
const listenForTaps = (target, offset) => {
    let start, lastTouch = 0, edge = 0
    target.addEventListener('touchstart', e => {
        const t = e.changedTouches[0]
        start = e.touches.length > 1 ? null : { x: t.screenX, y: t.screenY, time: e.timeStamp,
            hadSelection: hasSelection(target) }
        const r = view?.renderer
        edge = isPDF() || settings.flow !== 'scrolled' || !r ? 0
            : r.viewSize - r.end <= 3 ? 1 : r.start <= 1 ? -1 : 0
    }, { passive: true })
    target.addEventListener('touchend', e => {
        lastTouch = e.timeStamp
        if (!start) return
        const t = e.changedTouches[0]
        const dx = t.screenX - start.x, dy = t.screenY - start.y
        const { time, hadSelection } = start
        start = null
        if (Math.hypot(dx, dy) < 10) {
            if (e.timeStamp - time < 350 && !hadSelection && !hasSelection(target)
                && !e.target.closest?.('a[href], button, audio, video')) tap(t.clientX + offset(), t.clientY)
        // pulling past the end of a chapter in scrolled mode moves on
        } else if (edge > 0 && dy < -70) turn(1)
        else if (edge < 0 && dy > 90) turn(-1)
    }, { passive: true })
    target.addEventListener('click', e => {
        if (e.timeStamp - lastTouch < 800) return
        if (hasSelection(target) || e.target.closest?.('a[href]')) return
        tap(e.clientX + offset(), e.clientY)
    })
}
const hasSelection = target => (target.ownerDocument ? null : target.getSelection?.())?.type === 'Range'

const onKey = e => {
    if (!view || document.querySelector('dialog[open]') || e.target.matches?.('input')) return
    if (['ArrowRight', 'PageDown', ' '].includes(e.key)) turn(1)
    else if (['ArrowLeft', 'PageUp'].includes(e.key)) turn(-1)
    else if (e.key === 'Escape') showBars(!barsShown())
    else return
    e.preventDefault()
}
document.addEventListener('keydown', onKey)

const onSection = ({ detail: { doc } }) => {
    // Mark running text, so alignment settings leave centred titles and verse alone
    for (const node of doc.querySelectorAll('p, li, blockquote, dd, div')) {
        const { textAlign } = doc.defaultView.getComputedStyle(node)
        if (['start', 'left', 'justify', '-webkit-auto', ''].includes(textAlign))
            node.setAttribute('data-folio-flow', '')
    }
    listenForTaps(doc, () => doc.defaultView?.frameElement?.getBoundingClientRect().left ?? 0)
    doc.addEventListener('keydown', onKey)
    doc.addEventListener('gesturestart', e => e.preventDefault())
}

/* ---------- position ---------- */

let saveTimer
const save = () => {
    clearTimeout(saveTimer)
    saveTimer = null
    if (!location_ || !bookId) return
    const { cfi, fraction, tocItem } = location_
    const patch = { cfi, progress: fraction, chapter: tocItem?.label?.trim() ?? '' }
    // `atEnd` covers books whose last pages are not counted in the total
    if (view?.renderer.atEnd || fraction >= .999) patch.finished = true
    return store.updateBook(bookId, patch).catch(e => {
        console.error(e)
        toast('Couldn’t save your place')
    })
}
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (saveTimer) save() }
    else keepAwake()
})
addEventListener('pagehide', () => { if (saveTimer) save() })

const updateRunning = () => {
    if (!location_) return
    const { fraction, tocItem, time, pageText } = location_
    const r = view.renderer
    const chapter = tocItem?.label?.trim() ?? ''
    $('run-head').textContent = chapter
    const paged = !isPDF() && settings.flow === 'paginated' && r.pages > 2
    $('run-foot').textContent = {
        chapter: pageText ?? (paged ? `${Math.min(r.pages - 2, Math.max(1, r.page))} of ${r.pages - 2} in this section` : percent(fraction)),
        time: time ? `About ${minutes(time.total)} left in book` : percent(fraction),
        percent: percent(fraction),
        none: '',
    }[settings.footer]
    $('where-chapter').textContent = chapter
    $('where-percent').textContent = pageText ?? percent(fraction)
    if (document.activeElement !== $('seek') || !seeking) setSeek(fraction)
    $('next-chapter').hidden = !(!isPDF() && settings.flow === 'scrolled' && r.viewSize - r.end <= 3 && !r.atEnd)
}
const onRelocate = ({ detail }) => {
    location_ = detail
    updateRunning()
    clearTimeout(saveTimer)
    saveTimer = setTimeout(save, 500)
}

const setSeek = f => {
    const s = $('seek')
    s.value = f
    s.style.setProperty('--fill', `${f * 100}%`)
}
let seeking = false
$('seek').oninput = e => {
    seeking = true
    const f = +e.target.value
    e.target.style.setProperty('--fill', `${f * 100}%`)
    $('where-percent').textContent = isPDF()
        ? `Page ${Math.min(view.pageCount, Math.floor(f * view.pageCount) + 1)}` : percent(f)
}
$('seek').onchange = async e => {
    seeking = false
    rememberPlace()
    await view?.goToFraction(+e.target.value)
}

const rememberPlace = () => {
    if (!location_) return
    returnTo = { cfi: location_.cfi, fraction: location_.fraction }
    $('return').textContent = location_.pageText
        ? `Back to ${location_.pageText.replace(/ (of|\().*/, '').toLowerCase()}` : `Back to ${percent(returnTo.fraction)}`
    $('return').hidden = false
}
$('return').onclick = async () => {
    const to = returnTo
    returnTo = null
    $('return').hidden = true
    if (to) await view?.goTo(to.cfi)
}

/* ---------- contents ---------- */

const openTOC = () => {
    const items = []
    const walk = (list, d) => {
        for (const item of list) {
            const current = item === location_?.tocItem
            items.push(el('button', {
                class: 'toc-item', style: `--d:${Math.min(d, 4)}`, 'aria-current': current && 'true',
                onclick: async () => {
                    if (!item.href) return
                    $('toc').close()
                    rememberPlace()
                    showBars(false)
                    await view.goTo(item.href)
                },
            }, item.label?.trim() || 'Untitled'))
            if (item.subitems) walk(item.subitems, d + 1)
        }
    }
    walk(book?.toc ?? [], 0)
    $('go-page').hidden = !isPDF()
    $('go-page-input').value = ''
    $('toc-list').replaceChildren(...items.length ? items
        : [el('p', { class: 'none' }, 'This book has no table of contents. Use the slider to move around.')])
    $('toc').showModal()
    $('toc-list').querySelector('[aria-current]')?.scrollIntoView({ block: 'center' })
}

$('go-page').onsubmit = async e => {
    e.preventDefault()
    const page = view.pageFromLabel($('go-page-input').value)
    if (page < 0) return toast(`Enter a page from 1 to ${view.pageCount}`)
    $('go-page-input').blur()
    $('toc').close()
    rememberPlace()
    showBars(false)
    await view.goTo({ page })
}

/* ---------- screen lock ---------- */

let lock
const keepAwake = async () => {
    if (!settings.awake || reader.hidden) { lock?.release().catch(() => {}); lock = null; return }
    if (lock && !lock.released) return
    try { lock = await navigator.wakeLock?.request('screen') } catch { /* not allowed right now */ }
}

/* ---------- open and close ---------- */

export const open = async id => {
    const mine = ++opening
    // forgotten until the book has opened, so a broken one can't trap the app
    localStorage.removeItem('folio-open')
    teardown()
    reader.hidden = false
    $('library').inert = true
    $('loading').hidden = false
    for (const x of ['run-head', 'run-foot', 'bar-title', 'where-chapter', 'where-percent']) $(x).textContent = ''
    showBars(false)
    try {
        const [meta, data] = await Promise.all([store.getBook(id), store.getFile(id)])
        if (!meta || !data) throw new Error('This book is no longer on this device.')
        const parsed = await parse(meta.format, data, meta.name)
        if (mine !== opening) return
        const v = document.createElement(meta.format === 'pdf' ? 'folio-pdf' : 'foliate-view')
        stage.append(v)
        view = v
        book = parsed
        // a missing stylesheet or picture shouldn't stop a chapter from opening
        book.transformTarget?.addEventListener('data', ({ detail }) => {
            detail.data = Promise.resolve(detail.data).catch(e => {
                console.warn(`Failed to load ${detail.name}`, e)
                return ''
            })
        })
        reader.classList.toggle('pdf', isPDF())
        v.addEventListener('trim', e => store.updateBook(id, { trim: e.detail }).catch(console.warn))
        await v.open(parsed, meta)
        if (mine !== opening) return
        v.addEventListener('load', onSection)
        v.addEventListener('relocate', onRelocate)
        v.addEventListener('link', rememberPlace)
        v.addEventListener('swipe', e => turn(e.detail))
        listenForTaps(v, () => 0)
        applyLayout()
        await applyStyle()
        await v.init({ lastLocation: meta.cfi })
        if (mine !== opening) return
        if (!location_) throw new Error('This book couldn’t be displayed.')
        bookId = id
        $('bar-title').textContent = meta.title
        $('loading').hidden = true
        localStorage.setItem('folio-open', id)
        await store.updateBook(id, { opened: Date.now(), ...(meta.progress ? {} : { progress: location_.fraction }) })
        keepAwake()
    } catch (e) {
        console.error(e)
        if (mine !== opening) return
        await close()
        toast(e.message || 'This book couldn’t be opened.')
    }
}

const teardown = () => {
    clearTimeout(saveTimer)
    saveTimer = null
    try { view?.close() } catch (e) { console.warn(e) }
    view?.remove()
    try { book?.destroy?.() } catch (e) { console.warn(e) }
    view = book = bookId = location_ = returnTo = null
    turning = false
    queued = 0
    $('return').hidden = $('next-chapter').hidden = true
}

export const close = async () => {
    opening++
    if (location_ && bookId) await save()
    localStorage.removeItem('folio-open')
    teardown()
    reader.hidden = true
    $('library').inert = false
    showBars(false)
    keepAwake()
    await onExit?.()
}

export const init = exit => {
    onExit = exit
    $('close-book').onclick = close
    $('open-toc').onclick = openTOC
    $('next-chapter').onclick = () => turn(1)
    $('run-foot').onclick = () => set({
        footer: FOOTERS[(FOOTERS.indexOf(settings.footer) + 1) % FOOTERS.length] })
    // margins around the page also count as page
    reader.addEventListener('click', e => { if (e.target === reader) tap(e.clientX, e.clientY) })
    paintPage()
}
