import { $, el, icon, toast, menu, percent } from './ui.js'
import * as store from './store.js'
import { settings, set } from './settings.js'
import { makeBook } from '../vendor/foliate-js/view.js'
import { makeTextBook } from './txt.js'
import * as backup from './backup.js'

const CLOTHS = ['#0f5c62', '#7a2e3a', '#8a5a14', '#3c4f74', '#3f6140', '#5d3f67']
const SORTS = { recent: 'Recent', title: 'Title', author: 'Author', added: 'Date added' }

const text = x => !x ? '' : typeof x === 'string' ? x : x[Object.keys(x)[0]] ?? ''
const people = x => [x].flat().filter(Boolean)
    .map(p => typeof p === 'string' ? p : text(p.name)).filter(Boolean).join(', ')

export const parse = async (format, data, name) => format === 'txt' ? makeTextBook(data, name)
    : format === 'pdf' ? (await import('./pdf.js')).makePDF(data, name)
    : makeBook(new File([data], name))

const isZip = data => {
    const b = new Uint8Array(data, 0, Math.min(4, data.byteLength))
    return b[0] === 0x50 && b[1] === 0x4b
}

// some PDFs have a few stray bytes before the header
const isPDF = data => new TextDecoder('latin1').decode(new Uint8Array(data, 0, Math.min(1024, data.byteLength))).includes('%PDF-')

const thumbnail = async blob => {
    const url = URL.createObjectURL(blob)
    try {
        const img = new Image()
        img.src = url
        await img.decode()
        const scale = Math.min(1, 480 / (img.naturalWidth || 480))
        const canvas = document.createElement('canvas')
        canvas.width = Math.round((img.naturalWidth || 480) * scale)
        canvas.height = Math.round((img.naturalHeight || 720) * scale)
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
        const out = await new Promise(r => canvas.toBlob(r, 'image/jpeg', .85))
        return out && { type: out.type, data: await out.arrayBuffer() }
    } finally { URL.revokeObjectURL(url) }
}

const addOne = async file => {
    const data = await file.arrayBuffer()
    if (!data.byteLength) throw new Error('The file is empty.')
    const format = isZip(data) ? 'epub' : isPDF(data) ? 'pdf' : /\.(txt|text)$/i.test(file.name) ? 'txt' : null
    if (!format) throw new Error('Folio opens EPUB, PDF and TXT files.')
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
    const id = Array.from(hash.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('')
    if (await store.getBook(id)) return 'duplicate'

    // the PDF engine takes over the bytes it is given, so hand it its own copy
    const book = await parse(format, format === 'pdf' ? await file.arrayBuffer() : data, file.name).catch(e => {
        throw format !== 'epub' ? e : new Error('This EPUB is damaged or copy-protected.', { cause: e })
    })
    if (!book.sections?.length) throw new Error('This book has no readable pages.')
    const cover = await Promise.resolve(book.getCover?.())
        .then(b => b ? thumbnail(b) : null).catch(() => null)
    await store.addBook({
        id, format, name: file.name, size: data.byteLength, added: Date.now(), opened: 0,
        title: text(book.metadata?.title).trim() || file.name.replace(/\.[^.]+$/, ''),
        author: people(book.metadata?.author), hasCover: !!cover,
        progress: 0, cfi: null, chapter: '', finished: false, marks: [],
    }, data, cover)
    book.destroy?.()
    return 'added'
}

export const importFiles = async files => {
    let added = 0, duplicate = 0
    const failed = []
    for (const [i, file] of files.entries()) {
        toast(files.length > 1 ? `Adding ${i + 1} of ${files.length}…` : 'Adding…')
        try { await addOne(file) === 'added' ? added++ : duplicate++ }
        catch (e) {
            console.error(e)
            failed.push(`${file.name}: ${e.name === 'QuotaExceededError' ? 'not enough storage.' : e.message}`)
        }
    }
    // ask iOS not to clear the books when space runs low
    if (added) navigator.storage?.persist?.().catch(() => {})
    await render()
    toast(failed.length ? failed.length > 1 ? `${failed.length} files couldn’t be added. ${failed[0]}` : failed[0]
        : added ? `${added} ${added > 1 ? 'books' : 'book'} added`
        : duplicate > 1 ? 'Those books are already here' : 'That book is already here')
}

const coverURLs = new Map()
const coverURL = async book => {
    if (!book.hasCover) return null
    if (!coverURLs.has(book.id)) {
        const c = await store.getCover(book.id)
        if (!c) return null
        coverURLs.set(book.id, URL.createObjectURL(new Blob([c.data], { type: c.type })))
    }
    return coverURLs.get(book.id)
}
const makeCover = async (book, onclick) => {
    const url = await coverURL(book)
    const n = parseInt(book.id.slice(0, 4), 16) % CLOTHS.length
    return el('button', { class: 'cover', style: `--cloth:${CLOTHS[n]}`, onclick,
        'aria-label': `Open ${book.title}${book.progress ? `, ${percent(book.progress)} read` : ''}` },
    url ? el('img', { src: url, alt: '' })
        : el('span', { class: 'cloth' }, el('b', {}, book.title), el('span', {}, book.author)),
    book.progress > 0 ? el('i', { class: 'ribbon', style: `--p:${book.finished ? 1 : Math.min(1, book.progress)}` }) : null)
}

let openBook
export const init = open => {
    openBook = open
    const pick = () => $('file').click()
    $('import').onclick = pick
    $('import-empty').onclick = pick
    $('file').onchange = async e => {
        const files = Array.from(e.target.files)
        e.target.value = '' // let the same file be picked again
        if (files.length) await importFiles(files)
    }
    $('lib-more').onclick = async () => {
        const books = await store.listBooks()
        const size = books.reduce((n, b) => n + (b.size || 0), 0) / 1e6
        menu('Backup', [
            ...(books.length ? [
                { label: `Back up everything, books included (${size < 10 ? size.toFixed(1) : Math.round(size)} MB)`, run: () => makeBackup(true) },
                { label: 'Back up places, bookmarks and notes only', run: () => makeBackup(false) },
            ] : []),
            { label: 'Restore from a backup…', run: () => $('restore-file').click() },
        ])
    }
    $('restore-file').onchange = async e => {
        const [file] = e.target.files
        e.target.value = ''
        if (!file) return
        try {
            const { added, updated, missing } = await backup.restore(file, m => toast(m, { sticky: true }))
            if (added) navigator.storage?.persist?.().catch(() => {})
            const books = n => `${n} ${n === 1 ? 'book' : 'books'}`
            toast([added && `${books(added)} restored`, updated && `${books(updated)} updated`,
                missing && `${books(missing)} not in this backup. Add ${missing === 1 ? 'it' : 'them'} to Folio, then restore again`]
                .filter(Boolean).join('. ') || 'This backup has no books in it')
        } catch (err) {
            console.error(err)
            toast(err.name === 'QuotaExceededError' ? 'Not enough storage to restore everything.' : err.message)
        }
        await render()
    }
    $('sort').onclick = () => menu('Sort books', Object.entries(SORTS).map(([k, label]) =>
        ({ label, checked: settings.sort === k, run: () => { set({ sort: k }); render() } })))
}

const makeBackup = async withBooks => {
    try {
        toast('Preparing backup…', { sticky: true })
        const file = await backup.create(withBooks, m => toast(m, { sticky: true }))
        $('toast').hidden = true
        // sharing has to start from a tap, so the finished file waits for one
        menu(`Backup ready, ${(file.size / 1e6).toFixed(1)} MB`, [{ label: 'Save to Files or share…', run: () => backup.save(file) }])
    } catch (e) {
        console.error(e)
        toast(e.message || 'The backup couldn’t be made.')
    }
}

const bookMenu = book => menu(book.title, [
    { label: 'Open', run: () => openBook(book.id) },
    book.finished
        ? { label: 'Mark as not finished', run: () => patch(book, { finished: false }) }
        : { label: 'Mark as finished', run: () => patch(book, { finished: true }) },
    ...(book.progress ? [{ label: 'Start over', run: () => patch(book,
        { progress: 0, cfi: null, chapter: '', finished: false }) }] : []),
    { label: 'Rename…', run: () => {
        const title = prompt('Book title', book.title)?.trim()
        if (title) patch(book, { title })
    } },
    { label: 'Delete from Folio…', danger: true, run: () => menu('Delete this book, its bookmarks and highlights?', [
        { label: `Delete “${book.title}”`, danger: true, run: async () => {
            await store.deleteBook(book.id)
            URL.revokeObjectURL(coverURLs.get(book.id))
            coverURLs.delete(book.id)
            render()
        } },
    ]) },
])
const patch = async (book, p) => { await store.updateBook(book.id, p); render() }

const compare = {
    recent: (a, b) => Math.max(b.opened, b.added) - Math.max(a.opened, a.added),
    added: (a, b) => b.added - a.added,
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => a.author.localeCompare(b.author) || a.title.localeCompare(b.title),
}

let renderId = 0
export const render = async () => {
    const id = ++renderId
    const books = (await store.listBooks()).sort(compare[settings.sort] ?? compare.recent)
    const last = books.filter(b => b.opened && !b.finished).sort((a, b) => b.opened - a.opened)[0]
    const hero = last && [await makeCover(last, () => openBook(last.id)), el('div', {},
        el('h2', {}, last.title),
        el('p', {}, [percent(last.progress), last.chapter || last.author].filter(Boolean).join(' · ')),
        el('div', { class: 'row-btns' },
            el('button', { class: 'primary', onclick: () => openBook(last.id) }, 'Continue'),
            el('button', { class: 'icon-btn', 'aria-label': `Options for ${last.title}`, onclick: () => bookMenu(last) }, icon('more'))))]
    // the book at the top needn't show twice, unless the shelf is in a fixed order
    const shelf = settings.sort === 'recent' ? books.filter(b => b !== last) : books
    const cards = await Promise.all(shelf.map(async b => el('article', { class: 'book' },
        await makeCover(b, () => openBook(b.id)),
        el('div', { class: 'meta' },
            b.finished ? 'Finished' : b.opened ? percent(b.progress) : 'New',
            el('button', { class: 'icon-btn', 'aria-label': `Options for ${b.title}`, onclick: () => bookMenu(b) }, icon('more'))))))
    if (id !== renderId) return
    $('sort').textContent = SORTS[settings.sort]
    $('sort').hidden = books.length < 2
    $('empty').hidden = books.length > 0
    $('continue').hidden = !last
    $('continue').replaceChildren(...hero ?? [])
    $('grid').replaceChildren(...cards)
}
