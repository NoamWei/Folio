// Bookmarks and highlights. Kept with the book's record as a list of
// { id, type, at, text, note, color, chapter, place, fraction, edited, rects? }
// where `at` is an EPUB CFI or a "pdf:" position.
export const COLORS = { yellow: '#f0b429', green: '#4fae6d', blue: '#4b9be0', pink: '#e56b9d' }

export const newId = () => crypto.randomUUID()

const text = (x, max) => typeof x === 'string' ? x.slice(0, max) : ''
const number = x => Number.isFinite(x) ? x : 0

// marks that come from a backup file
export const cleanMarks = list => (Array.isArray(list) ? list : []).flatMap(m => {
    if (!['bookmark', 'highlight'].includes(m?.type) || !text(m.id, 64) || !text(m.at, 5000)) return []
    return [{
        id: text(m.id, 64), type: m.type, at: text(m.at, 5000), text: text(m.text, 20_000), note: text(m.note, 50_000),
        color: m.color in COLORS ? m.color : 'yellow', chapter: text(m.chapter, 500), place: text(m.place, 100),
        fraction: number(m.fraction), edited: number(m.edited),
        ...(Number.isInteger(m.page) ? { page: m.page } : {}),
        ...(Array.isArray(m.rects) ? { rects: m.rects.slice(0, 2000).map(r =>
            ({ page: number(r?.page), x: number(r?.x), y: number(r?.y), w: number(r?.w), h: number(r?.h) })) } : {}),
    }]
})

export const asText = (title, marks) => [title, ...marks.filter(m => m.type === 'highlight').map(m =>
    [`“${m.text}”`, m.note, [m.chapter, m.place].filter(Boolean).join(', ')].filter(Boolean).join('\n'))].join('\n\n')
