export const THEMES = {
    white: { name: 'White', bg: '#ffffff', fg: '#1a1a1a', link: '#0b6a70' },
    paper: { name: 'Paper', bg: '#f1f1ec', fg: '#262825', link: '#0f656b' },
    sepia: { name: 'Sepia', bg: '#f3e6cc', fg: '#4a3925', link: '#8a4b12' },
    sage: { name: 'Sage', bg: '#dbe6d8', fg: '#22301f', link: '#1d6246' },
    grey: { name: 'Grey', bg: '#c9ccd0', fg: '#1f2226', link: '#144f78' },
    slate: { name: 'Slate', bg: '#3b4148', fg: '#dcdfe2', link: '#93cfd2', dark: true },
    night: { name: 'Night', bg: '#15191b', fg: '#b9bfbf', link: '#7cc3c1', dark: true },
    black: { name: 'Black', bg: '#000000', fg: '#a3a5a6', link: '#6fb3b2', dark: true },
}

// `files` are bundled; the rest already ship with iOS
export const FONTS = {
    literata: { name: 'Literata', css: '"Folio Literata", Georgia, serif', files: 'literata' },
    newyork: { name: 'New York', css: 'ui-serif, "New York", Georgia, serif' },
    iowan: { name: 'Iowan', css: '"Iowan Old Style", Georgia, serif' },
    charter: { name: 'Charter', css: 'Charter, Georgia, serif' },
    palatino: { name: 'Palatino', css: 'Palatino, "Palatino Linotype", serif' },
    georgia: { name: 'Georgia', css: 'Georgia, serif' },
    source: { name: 'Source Serif', css: '"Folio Source Serif", Georgia, serif', files: 'source-serif-4' },
    lora: { name: 'Lora', css: '"Folio Lora", Georgia, serif', files: 'lora' },
    system: { name: 'San Francisco', css: '-apple-system, system-ui, sans-serif' },
    avenir: { name: 'Avenir Next', css: '"Avenir Next", system-ui, sans-serif' },
    atkinson: { name: 'Atkinson', css: '"Folio Atkinson", system-ui, sans-serif', files: 'atkinson-hyperlegible', fixed: true },
    dyslexic: { name: 'OpenDyslexic', css: '"Folio OpenDyslexic", system-ui, sans-serif', files: 'opendyslexic', fixed: true },
    original: { name: "Book's own", css: null },
}

export const DEFAULTS = {
    theme: 'paper', nightTheme: 'night', autoTheme: true,
    custom: { bg: '#e9e2f0', fg: '#2d2438' },
    font: 'literata', size: 19, line: 1.5, letter: 0, justify: false, hyphens: true,
    paragraphs: 'book', margin: 8, vmargin: 20,
    flow: 'paginated', turn: 'slide', columns: true, zones: 'standard',
    pdfFlow: 'paginated', pdfCrop: true, pdfTheme: true,
    footer: 'chapter', awake: true, sort: 'recent', markColor: 'yellow', version: 1,
}
const KEY = 'folio-settings'

const load = () => {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY)) ?? {}
        // PDFs used to scroll by default; move earlier installs to page turning once
        if (!saved.version) delete saved.pdfFlow
        return { ...DEFAULTS, ...saved, version: 1 }
    }
    catch { return { ...DEFAULTS } }
}
export const settings = load()

const listeners = new Set()
export const onChange = f => { listeners.add(f); return () => listeners.delete(f) }
export const set = patch => {
    Object.assign(settings, patch)
    try { localStorage.setItem(KEY, JSON.stringify(settings)) } catch { /* storage full */ }
    for (const f of listeners) f(patch)
}
export const resetText = () => set(Object.fromEntries(
    ['font', 'size', 'line', 'letter', 'justify', 'hyphens', 'paragraphs', 'margin', 'vmargin']
        .map(k => [k, DEFAULTS[k]])))

export const systemDark = matchMedia('(prefers-color-scheme: dark)')
systemDark.addEventListener('change', () => { for (const f of listeners) f({ system: true }) })

// which setting the theme picker currently writes to
export const themeKey = () => settings.autoTheme && systemDark.matches ? 'nightTheme' : 'theme'
const luminance = hex => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
    return .2126 * r + .7152 * g + .0722 * b
}
export const contrast = (a, b) => {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
    return (x + .05) / (y + .05)
}
export const currentTheme = () => {
    const id = settings[themeKey()]
    if (id !== 'custom') return { id, ...(THEMES[id] ?? THEMES.paper) }
    const { bg, fg } = settings.custom
    return { id, name: 'Custom', bg, fg, link: fg, dark: luminance(bg) < .2 }
}

// Fonts go into the book as blob URLs: the book's iframe has a blob: address,
// and this way it never depends on the service worker to find them offline.
const fontCache = new Map()
export const loadFontCSS = async id => {
    const font = FONTS[id]
    if (!font?.files) return ''
    if (!fontCache.has(id)) fontCache.set(id, (async () => {
        const family = font.css.split(',')[0]
        const faces = font.fixed
            ? ['400-normal', '400-italic', '700-normal', '700-italic'] : ['normal', 'italic']
        const css = await Promise.all(faces.map(async face => {
            const res = await fetch(`fonts/${font.files}-${face}.woff2`)
            if (!res.ok) throw new Error(`Font ${face}: ${res.status}`)
            const url = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: 'font/woff2' }))
            const weight = font.fixed ? face.slice(0, 3) : '200 900'
            return `@font-face{font-family:${family};src:url("${url}") format("woff2");font-weight:${weight};font-style:${face.includes('italic') ? 'italic' : 'normal'}}`
        }))
        return css.join('\n')
    })())
    try { return await fontCache.get(id) }
    catch (e) { fontCache.delete(id); console.warn(e); return '' }
}

export const bookCSS = fontFaces => {
    const s = settings
    const t = currentTheme()
    const font = FONTS[s.font]?.css
    const notCode = ':not(pre, code, kbd, samp, pre *, code *, svg *, math *)'
    return `${fontFaces}
    html { color-scheme: ${t.dark ? 'dark' : 'light'}; background: ${t.bg} !important; color: ${t.fg} !important;
        font-size: ${s.size}px !important; -webkit-text-size-adjust: none; text-size-adjust: none;
        touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
    body { background: none !important; color: inherit !important; font-size: 1rem !important;
        ${s.letter ? `letter-spacing: ${s.letter}em !important;` : ''} }
    body *:not(svg, svg *) { color: inherit !important; background-color: transparent !important; border-color: currentColor !important; }
    a:any-link, a:any-link * { color: ${t.link} !important; text-decoration-thickness: from-font; }
    ${font ? `html, body, body *${notCode} { font-family: ${font} !important; }` : ''}
    body, p, li, blockquote, dd, div { line-height: ${s.line} !important; }
    [data-folio-flow] { text-align: ${s.justify ? 'justify' : 'start'} !important;
        -webkit-hyphens: ${s.hyphens ? 'auto' : 'manual'} !important; hyphens: ${s.hyphens ? 'auto' : 'manual'} !important; }
    ${s.paragraphs === 'indent' ? `p[data-folio-flow] { margin-block: 0 !important; text-indent: 1.4em !important; }
        :is(h1,h2,h3,h4,h5,h6,hr) + p[data-folio-flow] { text-indent: 0 !important; }` : ''}
    ${s.paragraphs === 'space' ? 'p[data-folio-flow] { margin-block: 0 .85em !important; text-indent: 0 !important; }' : ''}
    h1, h2, h3, h4, h5, h6 { line-height: 1.25 !important; -webkit-hyphens: manual; hyphens: manual; text-wrap: balance; }
    pre { white-space: pre-wrap !important; }
    ::selection { background: ${t.link}55; }
    p, li, blockquote { orphans: 2; widows: 2; }`
}
