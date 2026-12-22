// Text matching shared by every format. Ignores case, accents, ligatures,
// curly quotes, line breaks and words split by a hyphen at the end of a line.
const SAME = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '−': '-', '‐': '-', '‑': '-' }

// `map[i]` is where character i of the folded text sits in the original
const fold = raw => {
    let out = ''
    const map = []
    const add = (c, i) => { out += c; for (let k = 0; k < c.length; k++) map.push(i) }
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i]
        if (c === '\u00ad') continue
        if (c === '-' && raw[i + 1] === '\n' && /\p{Ll}/u.test(raw[i + 2] ?? '')) { i++; continue }
        if (/\s/.test(c)) { if (out && !out.endsWith(' ')) add(' ', i) }
        else if (c < '\x80') add(c.toLowerCase(), i)
        else add(SAME[c] ?? c.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase(), i)
    }
    return { out, map }
}

const tidy = s => s.replace(/-\n(?=\p{Ll})/gu, '').replace(/\u00ad/g, '').replace(/\s+/g, ' ')

export const cleanText = s => tidy(s).trim()

export const findAll = (raw, query) => {
    const needle = fold(query).out.trim()
    if (!needle) return []
    const { out, map } = fold(raw)
    const found = []
    for (let i = out.indexOf(needle); i >= 0; i = out.indexOf(needle, i + needle.length)) {
        const start = map[i], end = map[i + needle.length - 1] + 1
        const pre = tidy(raw.slice(Math.max(0, start - 60), start)), post = tidy(raw.slice(end, end + 80))
        found.push({ start, end,
            // begin and end the excerpt on whole words
            pre: start > 60 ? pre.replace(/^\S*\s/, '…') : pre.trimStart(),
            match: tidy(raw.slice(start, end)),
            post: end + 80 < raw.length ? post.replace(/\s\S*$/, '…') : post.trimEnd() })
    }
    return found
}

const BLOCK = /^(address|article|aside|blockquote|br|body|caption|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|t[dhr]|ul)$/i

// The text of a chapter, with a way back from offsets to a range in it
export const readDocument = doc => {
    const nodes = [], starts = []
    let raw = '', lastBlock
    const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        let block = node.parentElement
        if (/^(script|style|rt|rp)$/i.test(block?.localName ?? '')) continue
        while (block && !BLOCK.test(block.localName)) block = block.parentElement
        if (raw && block !== lastBlock) raw += '\n\n'
        lastBlock = block
        nodes.push(node)
        starts.push(raw.length)
        raw += node.nodeValue
    }
    const at = (offset, end) => {
        let i = starts.findLastIndex(s => end ? s < offset : s <= offset)
        if (i < 0) i = 0
        return [nodes[i], Math.min(nodes[i].nodeValue.length, offset - starts[i])]
    }
    return { raw, range: (start, end) => {
        const range = doc.createRange()
        range.setStart(...at(start, false))
        range.setEnd(...at(end, true))
        return range
    } }
}
