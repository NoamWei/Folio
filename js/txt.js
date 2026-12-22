// Turns a plain text file into the book interface foliate-js expects.
const HEADING = /^(?:(?:chapter|part|book|section|act|canto|volume)\s+(?:[ivxlcdm]+|\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[- ]\w+)?|thirty(?:[- ]\w+)?|the \w+)\b.{0,70}|prologue|epilogue|introduction|preface|foreword|afterword|appendix(?:\s+\w+)?)[.:]?$/i
const MAX_SECTION = 120_000

export const decode = buffer => {
    const b = new Uint8Array(buffer)
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b)
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b)
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b) }
    catch { return new TextDecoder('windows-1252').decode(b) }
}

const escape = s => s.replace(/[&<>"]/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

const toParagraphs = text => {
    // characters that are not allowed in XHTML would break the whole chapter
    // eslint-disable-next-line no-control-regex
    text = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    const blocks = text.split(/\n[ \t]*\n+/)
    const lines = text.split('\n').filter(l => l.trim())
    // Files without blank lines use one line per paragraph
    if (blocks.length < lines.length / 40) return lines.map(l => l.trim())
    return blocks.map(b => b.trim().replace(/\s*\n\s*/g, ' ')).filter(Boolean)
}

export const makeTextBook = (buffer, name) => {
    const chapters = []
    let current
    const start = title => chapters.push(current = { title, paras: [], length: 0 })
    for (const p of toParagraphs(decode(buffer))) {
        const heading = p.length < 90 && HEADING.test(p)
        // consecutive headings with nothing between them are a contents list
        if (heading) start(p)
        else {
            if (!current) start(null)
            if (current.length > MAX_SECTION) start(null)
            current.paras.push(p)
            current.length += p.length
        }
    }
    const kept = chapters.filter(c => c.paras.length)
    if (!kept.length) throw new Error('This text file is empty.')

    const title = name.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim() || 'Untitled'
    const html = c => `<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>${escape(title)}</title></head><body>${
        c.title ? `<h2>${escape(c.title)}</h2>` : ''}${
        c.paras.map(p => `<p>${escape(p)}</p>`).join('')}</body></html>`
    const urls = new Map()
    const sections = kept.map((c, i) => ({
        id: i,
        size: c.length + 1,
        load: () => {
            if (!urls.has(i)) urls.set(i, URL.createObjectURL(
                new Blob([html(c)], { type: 'application/xhtml+xml' })))
            return urls.get(i)
        },
        unload: () => { URL.revokeObjectURL(urls.get(i)); urls.delete(i) },
        createDocument: () => new DOMParser().parseFromString(html(c), 'application/xhtml+xml'),
    }))
    const toc = kept.flatMap((c, i) => c.title ? [{ label: c.title, href: String(i) }] : [])
    return {
        metadata: { title, language: 'en' },
        sections, toc,
        resolveHref: href => ({ index: Number(href), anchor: () => 0 }),
        splitTOCHref: href => [Number(href), null],
        getTOCFragment: doc => doc.documentElement,
        isExternal: href => /^\w+:/.test(href),
        getCover: () => null,
        destroy: () => { for (const u of urls.values()) URL.revokeObjectURL(u) },
    }
}
