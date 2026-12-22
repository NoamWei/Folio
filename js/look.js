import { $, el } from './ui.js'
import { settings, set, resetText, themeKey, currentTheme, contrast, THEMES, FONTS } from './settings.js'
import { showBars, kind } from './reader.js'

let tab = 'page'

const seg = (key, options) => el('div', { class: 'seg', role: 'group' }, options.map(([value, label]) =>
    el('button', { 'aria-pressed': String(settings[key] === value), onclick: () => { set({ [key]: value }); render() } }, label)))

const toggle = (key, after) => el('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: settings[key],
    onchange: e => { set({ [key]: e.target.checked }); after?.() } })

const row = (label, control, note) => el('label', { class: 'row' },
    el('span', {}, label, note ? el('small', {}, note) : null), control)
// buttons inside a <label> would all receive its clicks
const group = (label, control, note) => {
    const r = el('div', { class: 'row' }, el('span', {}, label, note ? el('small', {}, note) : null), control)
    control.setAttribute('aria-label', label)
    return r
}

const slider = (label, key, min, max, step, format) => {
    const out = el('output', {}, format(settings[key]))
    const fill = v => `--fill:${(v - min) / (max - min) * 100}%`
    let frame
    const input = el('input', { type: 'range', min, max, step, value: settings[key], style: fill(settings[key]),
        oninput: e => {
            const v = +e.target.value
            e.target.style.cssText = fill(v)
            out.textContent = format(v)
            cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => set({ [key]: v }))
        } })
    return el('label', { class: 'row' }, el('span', {}, label), el('span', { class: 'slider' }, input), out)
}

const common = () => [
    group('Tap to turn', seg('zones', [['standard', 'Sides'], ['onehand', 'One hand'], ['off', 'Off']])),
    group('Footer', seg('footer', [['chapter', 'Page'],
        ...(kind() === 'pdf' ? [] : [['time', 'Time']]), ['percent', '%'], ['none', 'Off']])),
    row('Keep screen on', toggle('awake')),
]

const pages = {
    page: () => {
        const active = settings[themeKey()]
        const swatch = (id, t) => el('button', { class: 'swatch', style: `background:${t.bg};color:${t.fg}`,
            'aria-pressed': String(active === id), onclick: () => { set({ [themeKey()]: id }); render() } }, t.name)
        const out = [el('div', { class: 'swatches' },
            Object.entries(THEMES).map(([id, t]) => swatch(id, t)),
            swatch('custom', { ...settings.custom, name: 'Custom' }))]
        if (active === 'custom') {
            const warning = el('p', { class: 'warn' }, 'These colors are close together and may be hard to read.')
            const check = () => warning.hidden = contrast(settings.custom.bg, settings.custom.fg) >= 4.5
            const color = (label, k) => row(label, el('input', { type: 'color', value: settings.custom[k],
                oninput: e => {
                    set({ custom: { ...settings.custom, [k]: e.target.value } })
                    const s = document.querySelector('.swatch[aria-pressed=true]')
                    s.style.cssText = `background:${settings.custom.bg};color:${settings.custom.fg}`
                    check()
                } }))
            check()
            out.push(color('Page color', 'bg'), color('Text color', 'fg'), warning)
        }
        if (kind() === 'pdf') out.push(row('Color PDF pages', toggle('pdfTheme'),
            'Turn off to see pages as they were printed'))
        out.push(row('Match iPhone appearance', toggle('autoTheme', render),
            'Keeps one page color for light mode and another for dark mode'))
        return out
    },
    text: () => [
        el('div', { class: 'fonts' }, Object.entries(FONTS).map(([id, f]) => el('button', {
            class: 'font', 'aria-pressed': String(settings.font === id), onclick: () => {
                set({ font: id })
                for (const b of document.querySelectorAll('.font')) b.setAttribute('aria-pressed', String(b.dataset.id === id))
            }, 'data-id': id }, el('b', { style: `font-family:${(f.css ?? 'serif').replaceAll('"', "'")}` }, 'Ag'), f.name))),
        slider('Size', 'size', 12, 40, 1, v => String(v)),
        slider('Line spacing', 'line', 1.1, 2.2, .05, v => v.toFixed(2)),
        slider('Letter spacing', 'letter', -.02, .12, .01, v => `${Math.round(v * 100)}%`),
        group('Paragraphs', seg('paragraphs', [['book', 'Book'], ['indent', 'Indent'], ['space', 'Spaced']])),
        row('Justify text', toggle('justify')),
        row('Hyphenate', toggle('hyphens')),
        el('button', { class: 'text-btn', style: 'padding:0', onclick: () => { resetText(); render() } }, 'Reset text and margins'),
    ],
    layout: () => kind() === 'pdf' ? [
        group('Reading', seg('pdfFlow', [['scrolled', 'Scroll'], ['paginated', 'Pages']])),
        row('Trim margins', toggle('pdfCrop'), 'Makes the text larger by hiding empty edges'),
        group('Page turn', seg('turn', [['slide', 'Slide'], ['fade', 'Fade'], ['none', 'None']])),
        ...common(),
    ] : [
        group('Reading', seg('flow', [['paginated', 'Pages'], ['scrolled', 'Scroll']])),
        ...(settings.flow === 'paginated' ? [
            group('Page turn', seg('turn', [['slide', 'Slide'], ['fade', 'Fade'], ['none', 'None']])),
            row('Two columns in landscape', toggle('columns')),
        ] : []),
        slider('Side margins', 'margin', 3, 18, 1, v => `${v}%`),
        slider('Top and bottom', 'vmargin', 0, 70, 2, v => String(v)),
        ...common(),
    ],
}

const render = () => {
    const pdf = kind() === 'pdf'
    document.querySelector('[data-tab=text]').hidden = pdf // a PDF has fixed type
    if (pdf && tab === 'text') tab = 'page'
    for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab))
    $('look-body').replaceChildren(...pages[tab]())
}

export const init = () => {
    for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => {
        tab = b.dataset.tab
        render()
        $('look-body').scrollTop = 0
    }
    $('open-look').onclick = () => {
        render()
        document.getElementById('reader').classList.remove('bars')
        showBars(false)
        $('look').showModal()
        document.querySelector('.font[aria-pressed=true]')?.scrollIntoView({ inline: 'center', block: 'nearest' })
    }
    // one tap between the last light page and the last dark page
    $('quick-theme').onclick = () => {
        const dark = currentTheme().dark
        const key = themeKey()
        const other = dark ? settings.lastLight ?? 'paper' : settings.lastDark ?? 'night'
        set({ [dark ? 'lastDark' : 'lastLight']: settings[key], [key]: other })
    }
}
