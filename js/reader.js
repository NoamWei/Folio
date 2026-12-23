import { $, el, icon, toast, percent, minutes } from './ui.js'
import * as store from './store.js'
import { settings, set, onChange, currentTheme, bookCSS, loadFontCSS } from './settings.js'
import { parse } from './library.js'
import { COLORS, newId, asText } from './marks.js'
import { findAll, readDocument, cleanText } from './text.js'
import { Overlayer } from '../vendor/foliate-js/overlayer.js'
import * as CFI from '../vendor/foliate-js/epubcfi.js'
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
    else if (!keys.every(k => ['zones', 'sort', 'markColor'].includes(k))) applyStyle()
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
const tap = (x, y, mark) => {
    if (barsShown()) return showBars(false)
    if (mark) return editMark(mark)
    if (isPDF()) {
        const own = view.markAt(x, y)
        if (own) return editMark(own)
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
// A short touch on a page that is still gliding counts as a tap too: it catches
// the page, so the finger may drift a little or iOS may take the touch over.
// Holding the finger down stops the page without turning it.
let lastScroll = -1e9
const listenForTaps = (target, offset) => {
    let start, lastTouch = 0, edge = 0
    target.addEventListener('touchstart', e => {
        const t = e.changedTouches[0]
        start = e.touches.length > 1 ? null : { x: t.screenX, y: t.screenY, time: e.timeStamp,
            hadSelection: hasSelection(target), gliding: performance.now() - lastScroll < 250 }
        const r = view?.renderer
        edge = isPDF() || settings.flow !== 'scrolled' || !r ? 0
            : r.viewSize - r.end <= 3 ? 1 : r.start <= 1 ? -1 : 0
    }, { passive: true })
    const lift = e => {
        lastTouch = e.timeStamp
        if (!start) return
        if (e.type === 'touchcancel' && !start.gliding) { start = null; return }
        const t = e.changedTouches[0]
        const dx = t.screenX - start.x, dy = t.screenY - start.y
        const { time, hadSelection, gliding } = start
        const cancelled = e.type === 'touchcancel'
        start = null
        if (Math.hypot(dx, dy) < 10 || gliding && !cancelled && Math.abs(dy) < 18 && Math.abs(dx) < Math.abs(dy)) {
            // a tap away from selected text only lets go of it
            if (hadSelection) return dropSelection(target)
            // `preventDefault` keeps the same touch from also clicking whatever opens under it
            if (e.timeStamp - time < 350 && !hasSelection(target)
                && !e.target.closest?.('a[href], button, audio, video')) {
                if (e.cancelable) e.preventDefault()
                tap(t.clientX + offset(), t.clientY, markIn(target, t.clientX, t.clientY))
            }
        } else if (cancelled) {
            return
        // pulling past the end of a chapter in scrolled mode moves on
        } else if (edge > 0 && dy < -70) turn(1)
        else if (edge < 0 && dy > 90) turn(-1)
    }
    target.addEventListener('touchend', lift, { passive: false })
    target.addEventListener('touchcancel', lift)
    target.addEventListener('click', e => {
        if (e.timeStamp - lastTouch < 800) return
        if (hasSelection(target) || e.target.closest?.('a[href]')) return
        tap(e.clientX + offset(), e.clientY, markIn(target, e.clientX, e.clientY))
    })
}
const selectionOf = target => (target.ownerDocument ?? target).getSelection?.()
const hasSelection = target => selectionOf(target)?.type === 'Range'
const dropSelection = target => { selectionOf(target)?.removeAllRanges(); hideSelectBar() }

const onKey = e => {
    if (!view || document.querySelector('dialog[open]') || e.target.matches?.('input, textarea')) return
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
    doc.addEventListener('selectionchange', () => onSelection(doc))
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
    const { fraction, tocItem, time, pageText, pageShort } = location_
    const r = view.renderer
    const chapter = tocItem?.label?.trim() ?? ''
    const paged = !isPDF() && settings.flow === 'paginated' && r.pages > 2
    $('run-foot').textContent = {
        chapter: pageShort ?? (paged ? `${Math.min(r.pages - 2, Math.max(1, r.page))} / ${r.pages - 2}` : percent(fraction)),
        time: time ? `${minutes(time.total)} left` : percent(fraction),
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
    updateBookmark()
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

/* ---------- bookmarks and highlights ---------- */

let marks = []
const saveMarks = () => store.updateBook(bookId, { marks }).catch(e => {
    console.error(e)
    toast('Couldn’t save. Storage may be full.')
})
const byPlace = (a, b) => {
    if (a.at.startsWith('epubcfi') && b.at.startsWith('epubcfi')) try { return CFI.compare(a.at, b.at) } catch { /* fall through */ }
    return (a.page ?? 0) - (b.page ?? 0) || (a.rects?.[0]?.y ?? 0) - (b.rects?.[0]?.y ?? 0) || a.fraction - b.fraction
}
const setMarks = list => {
    marks = list.sort(byPlace)
    drawMarks()
    updateBookmark()
    return saveMarks()
}

const isHere = m => {
    if (!location_ || m.type !== 'bookmark') return false
    if (isPDF()) return m.page === location_.page
    try {
        return CFI.compare(m.at, CFI.collapse(location_.cfi)) >= 0
            && CFI.compare(m.at, CFI.collapse(location_.cfi, true)) < 0
    } catch { return false }
}
const updateBookmark = () => {
    const on = marks.some(isHere)
    $('bookmark').setAttribute('aria-pressed', String(on))
    $('page-ribbon').hidden = !on
}
const placeText = () => isPDF() ? view.labelOf(location_.page) : percent(location_.fraction)
const newMark = more => ({ id: newId(), chapter: location_.tocItem?.label?.trim() ?? '', place: placeText(),
    fraction: location_.fraction, note: '', text: '', edited: Date.now(), ...more })

$('bookmark').onclick = () => {
    if (!location_) return
    if (marks.some(isHere)) return setMarks(marks.filter(m => !isHere(m)))
    setMarks([...marks, newMark(isPDF()
        ? { type: 'bookmark', at: location_.cfi, page: location_.page }
        : { type: 'bookmark', at: CFI.collapse(location_.cfi), text: cleanText(location_.range?.toString().slice(0, 160) ?? '') })])
}

// EPUB marks are drawn onto the chapter that is open
let found = [], foundAt = -1
const drawMarks = () => {
    if (isPDF()) {
        view.setMarks(marks)
        view.setFound(found, found[foundAt])
        return
    }
    const page = view?.renderer?.getContents?.()[0]
    if (!page?.overlayer) return
    for (const key of page.overlayer.folioKeys ?? []) page.overlayer.remove(key)
    const keys = page.overlayer.folioKeys = []
    const draw = (key, at, color) => {
        try {
            const { index, anchor } = view.resolveCFI(at)
            if (index !== page.index) return
            page.overlayer.add(key, anchor(page.doc), Overlayer.highlight, { color })
            keys.push(key)
        } catch (e) { console.warn('Mark can’t be shown', e) }
    }
    for (const m of marks) if (m.type === 'highlight') draw(m.id, m.at, COLORS[m.color])
    for (const [i, f] of found.entries()) if (f.index === page.index) {
        draw(`find-${i}`, f.at, '#f07b2d')
        if (i === foundAt) draw(`find-${i}-current`, f.at, '#f07b2d')
    }
}
const markIn = (doc, x, y) => {
    const page = isPDF() ? null : view?.renderer?.getContents?.().find(c => c.doc === doc)
    const [key] = page?.overlayer?.hitTest({ x, y }) ?? []
    return marks.find(m => m.id === key)
}

const goToMark = async m => {
    rememberPlace()
    showBars(false)
    if (m.rects) await view.showSpot(m.rects[0])
    else await view.goTo(m.at)
}

// keep a floating bar off the text it belongs to
const placeBar = (bar, rects, offset = 0) => {
    const bottom = Math.max(...Array.from(rects, r => r.bottom + offset))
    bar.classList.toggle('up', bottom > innerHeight - 130)
}
const frameTop = doc => doc.defaultView?.frameElement?.getBoundingClientRect().top ?? 0

/* selecting text */

let selection = null, selectTimer
const hideSelectBar = () => { selection = null; $('select-bar').hidden = true; updateFindBar() }
const onSelection = doc => {
    clearTimeout(selectTimer)
    // wait until the finger stops, and let the buttons be pressed before
    // the bar goes away when iOS drops the selection
    selectTimer = setTimeout(() => {
        if (!view) return
        const sel = doc.getSelection()
        const text = sel?.type === 'Range' ? cleanText(sel.toString()) : ''
        const range = text && sel.getRangeAt(0)
        if (!text || isPDF() && !view.contains(range.commonAncestorContainer)) return hideSelectBar()
        selection = { doc, text, range: range.cloneRange() }
        showBars(false)
        $('find-bar').hidden = true
        $('select-bar').hidden = false
        placeBar($('select-bar'), range.getClientRects(), frameTop(doc))
    }, 280)
}
document.addEventListener('selectionchange', () => { if (isPDF()) onSelection(document) })
const takeSelection = () => {
    const s = selection
    s?.doc.getSelection()?.removeAllRanges()
    hideSelectBar()
    return s
}
const highlight = color => {
    if (!selection) return
    const { text, range, doc } = selection
    let where
    if (isPDF()) where = view.locate(range)
    else {
        const page = view.renderer.getContents().find(c => c.doc === doc)
        where = page && { at: view.getCFI(page.index, range) }
    }
    takeSelection()
    if (!where) { toast('That text can’t be highlighted'); return }
    set({ markColor: color })
    const mark = newMark({ type: 'highlight', text, color, ...where })
    if (isPDF()) Object.assign(mark, { place: view.labelOf(where.page), chapter: view.chapterOf(where.page) })
    setMarks([...marks, mark])
    return mark
}
const copy = async text => {
    try { await navigator.clipboard.writeText(text); toast('Copied') }
    catch (e) { console.warn(e); toast('Couldn’t copy') }
}
const dots = (parent, current, pick) => parent.replaceChildren(...Object.entries(COLORS).map(([name, c]) =>
    el('button', { class: 'dot', style: `--c:${c}`, 'aria-label': `Highlight in ${name}`,
        'aria-pressed': current && String(current === name), onclick: () => pick(name) })))
dots($('select-dots'), null, highlight)
$('select-copy').onclick = () => { const s = takeSelection(); if (s) copy(s.text) }
$('select-note').onclick = () => {
    const mark = highlight(settings.markColor)
    if (mark) { editMark(mark); $('mark-note').focus() }
}

/* one highlight */

let editing = null
const change = patch => {
    editing = { ...editing, ...patch, edited: Date.now() }
    setMarks(marks.map(m => m.id === editing.id ? editing : m))
}
const editMark = mark => {
    editing = mark
    const paint = () => dots($('mark-dots'), editing.color, color => { change({ color }); paint() })
    paint()
    $('mark-h').textContent = mark.place || 'Highlight'
    $('mark-text').textContent = mark.text
    $('mark-note').value = mark.note
    $('mark').showModal()
    // don't bring up the keyboard just for looking
    document.activeElement?.blur()
}
let noteTimer
const saveNote = () => {
    clearTimeout(noteTimer)
    if (editing && $('mark-note').value !== editing.note) change({ note: $('mark-note').value })
}
$('mark-note').oninput = () => { clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 400) }
$('mark').addEventListener('close', () => { saveNote(); editing = null; if ($('toc').open) showList() })
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNote() })
$('mark-copy').onclick = () => copy([editing.text, $('mark-note').value].filter(Boolean).join('\n\n'))
const removeMark = mark => {
    setMarks(marks.filter(m => m.id !== mark.id))
    const book = bookId
    toast(mark.type === 'bookmark' ? 'Bookmark removed' : 'Highlight deleted', { label: 'Undo', run: () => {
        if (bookId !== book) return
        setMarks([...marks, mark])
        if ($('toc').open) showList()
    } })
}
$('mark-delete').onclick = () => {
    const mark = { ...editing, note: $('mark-note').value }
    editing = null
    $('mark').close()
    removeMark(mark)
}

/* ---------- search ---------- */

let query = '', searchRun = 0
const LIMIT = 500
const searchBook = async function* (text) {
    if (isPDF()) { yield* view.search(text); return }
    const { sections } = book
    for (const [index, section] of sections.entries()) {
        if (section.linear !== 'no' && section.createDocument) {
            const doc = await section.createDocument()
            const { raw, range } = readDocument(doc)
            const items = findAll(raw, text).map(m => {
                const r = range(m.start, m.end)
                return { ...m, index, at: view.getCFI(index, r), chapter: view.getProgressOf(index, r).tocItem?.label?.trim() ?? '' }
            })
            yield { progress: (index + 1) / sections.length, items }
        }
    }
}
const endSearch = () => {
    searchRun++
    query = ''
    found = []
    foundAt = -1
    $('search-input').value = ''
    $('search-list').replaceChildren()
    $('search-status').textContent = ''
    updateFindBar()
}
const runSearch = async text => {
    const run = ++searchRun, v = view
    query = text
    found = []
    foundAt = -1
    drawMarks()
    updateFindBar()
    $('search-list').replaceChildren()
    const status = $('search-status')
    if (text.length < 2) { status.textContent = text ? 'Type at least two letters' : ''; return }
    status.textContent = 'Searching…'
    let paused = performance.now(), scanned = false
    try {
        for await (const step of searchBook(text)) {
            if (run !== searchRun || v !== view) return
            scanned ||= step.scanned
            const items = step.items.slice(0, LIMIT - found.length)
            const first = found.length
            found.push(...items)
            $('search-list').append(...items.map((f, i) => el('button', { class: 'hit', onclick: () => {
                $('search').close()
                showFound(first + i, true)
            } }, f.pre, el('b', {}, f.match), f.post,
            el('small', {}, isPDF() ? [view.labelOf(f.page), view.chapterOf(f.page)].filter(Boolean).join(' · ') : f.chapter))))
            status.textContent = `${found.length} found · searching ${percent(step.progress)}`
            if (found.length >= LIMIT) break
            // give typing and scrolling a turn
            if (performance.now() - paused > 30) { await new Promise(r => setTimeout(r)); paused = performance.now() }
        }
    } catch (e) {
        console.error(e)
        if (run === searchRun) status.textContent = 'The search stopped because part of this book can’t be read.'
        return
    }
    if (run !== searchRun) return
    status.textContent = scanned ? 'This PDF is made of scanned pictures, so there is no text to search.'
        : !found.length ? `No matches for “${text}”`
        : found.length >= LIMIT ? `Showing the first ${LIMIT} matches` : `${found.length} ${found.length > 1 ? 'matches' : 'match'}`
    drawMarks()
    updateFindBar()
}
const showFound = async (i, first) => {
    if (!found[i]) return
    if (first && foundAt < 0) rememberPlace()
    foundAt = i
    updateFindBar()
    showBars(false)
    if (isPDF()) {
        await view.showFound(found[i], found)
        placeBar($('find-bar'), [...view.querySelectorAll('.current')].map(e => e.getBoundingClientRect()))
    } else {
        await view.goTo(found[i].at)
        drawMarks()
        const page = view?.renderer.getContents()[0]
        if (page && found[i]) placeBar($('find-bar'),
            view.resolveCFI(found[i].at).anchor(page.doc).getClientRects(), frameTop(page.doc))
    }
}
const updateFindBar = () => {
    $('find-bar').hidden = foundAt < 0 || !$('select-bar').hidden
    $('find-count').textContent = `${foundAt + 1} of ${found.length}`
    $('find-prev').disabled = foundAt <= 0
    $('find-next').disabled = foundAt >= found.length - 1
}
$('find-prev').onclick = () => showFound(foundAt - 1)
$('find-next').onclick = () => showFound(foundAt + 1)
$('find-close').onclick = () => { endSearch(); drawMarks() }
const openSearch = () => {
    showBars(false)
    for (const [i, hit] of [...$('search-list').children].entries()) hit.toggleAttribute('aria-current', i === foundAt)
    $('search').showModal()
    if (foundAt >= 0) $('search-list').children[foundAt]?.scrollIntoView({ block: 'center' })
    else $('search-input').focus()
}
$('find-count').onclick = openSearch
$('open-search').onclick = openSearch
let searchTimer
$('search-input').oninput = e => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { if (view) runSearch(e.target.value.trim()) }, 350)
}
$('search-form').onsubmit = e => {
    e.preventDefault()
    clearTimeout(searchTimer)
    $('search-input').blur() // puts the keyboard away
    const text = $('search-input').value.trim()
    if (text !== query) runSearch(text)
}

/* ---------- contents ---------- */

let list = 'toc'
const showList = () => {
    for (const b of document.querySelectorAll('[data-list]')) b.setAttribute('aria-selected', String(b.dataset.list === list))
    $('go-page').hidden = !isPDF() || list !== 'toc'
    if (list === 'toc') return showTOC()
    const mine = marks.filter(m => m.type === list)
    const detail = m => [m.chapter, m.place].filter(Boolean).join(' · ')
    const open = m => () => { $('toc').close(); goToMark(m) }
    $('toc-list').replaceChildren(...!mine.length ? [el('p', { class: 'none' }, list === 'bookmark'
        ? 'No bookmarks yet. Tap the ribbon at the top of the screen to mark a page.'
        : 'No highlights yet. Hold a finger on a word, then pick a color.')]
    : list === 'bookmark' ? mine.map(m => el('div', { class: 'item' },
        el('button', { onclick: open(m) }, m.text ? el('q', {}, m.text) : m.place, el('small', {}, m.text ? detail(m) : m.chapter)),
        el('button', { class: 'icon-btn', 'aria-label': `Remove bookmark, ${detail(m)}`, onclick: () => { removeMark(m); showList() } }, icon('close'))))
    : [el('button', { class: 'text-btn', style: 'padding:0', onclick: () => copy(asText($('bar-title').textContent, mine)) }, 'Copy all highlights'),
        ...mine.map(m => el('div', { class: 'item colored', style: `--c:${COLORS[m.color]}` },
            el('button', { onclick: open(m) }, el('q', {}, m.text), m.note ? el('em', {}, m.note) : null, el('small', {}, detail(m))),
            el('button', { class: 'icon-btn', 'aria-label': 'Edit highlight', onclick: () => editMark(m) }, icon('more'))))])
    $('toc-list').scrollTop = 0
}
for (const b of document.querySelectorAll('[data-list]')) b.onclick = () => { list = b.dataset.list; showList() }
const openTOC = () => {
    $('toc').showModal()
    showList()
}
const showTOC = () => {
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
    $('go-page-input').value = ''
    $('toc-list').replaceChildren(...items.length ? items
        : [el('p', { class: 'none' }, 'This book has no table of contents. Use the slider to move around.')])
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
    for (const x of ['run-foot', 'bar-title', 'where-chapter', 'where-percent']) $(x).textContent = ''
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
        // the chapter's own drawing layer is attached right after this event
        v.addEventListener('create-overlay', () => queueMicrotask(drawMarks))
        listenForTaps(v, () => 0)
        const scroller = isPDF() ? v : v.renderer
        scroller?.addEventListener('scroll', () => { lastScroll = performance.now() }, { passive: true })
        marks = meta.marks ?? []
        applyLayout()
        await applyStyle()
        await v.init({ lastLocation: meta.cfi })
        if (mine !== opening) return
        if (!location_) throw new Error('This book couldn’t be displayed.')
        bookId = id
        $('bar-title').textContent = meta.title
        drawMarks()
        updateBookmark()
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
    clearTimeout(selectTimer)
    clearTimeout(searchTimer)
    marks = []
    hideSelectBar()
    endSearch()
    $('page-ribbon').hidden = true
    list = 'toc'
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
