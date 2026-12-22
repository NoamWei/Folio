export const $ = id => document.getElementById(id)

export const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue
        if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
        else if (k === 'style') node.style.cssText = v
        else if (k === 'class') node.className = v
        else node.setAttribute(k, v === true ? '' : v)
    }
    node.append(...children.flat().filter(c => c != null))
    return node
}

export const icon = name => {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    const use = document.createElementNS(ns, 'use')
    use.setAttribute('href', `#i-${name}`)
    svg.append(use)
    return svg
}

for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', e => {
    if (e.target === dialog || e.target.closest('[data-close]')) dialog.close()
})

let timer
export const toast = (message, action) => {
    const t = $('toast')
    clearTimeout(timer)
    t.replaceChildren(message)
    if (action?.run) t.append(el('button', { onclick: () => { t.hidden = true; action.run() } }, action.label))
    t.hidden = false
    // a modal dialog would otherwise cover it
    ;(document.querySelector('dialog[open]') ?? document.body).append(t)
    if (!action?.sticky) timer = setTimeout(() => t.hidden = true, 4500)
}

// items: { label, run, danger, checked }
export const menu = (title, items) => {
    $('menu-h').textContent = title
    $('menu-list').replaceChildren(...items.map(i => el('button', {
        class: i.danger && 'danger',
        role: i.checked != null && 'menuitemradio',
        'aria-checked': i.checked != null && String(i.checked),
        onclick: () => { $('menu').close(); i.run() },
    }, i.label)))
    $('menu').showModal()
}

export const percent = f => `${Math.min(100, Math.max(0, Math.round((f || 0) * 100)))}%`
export const minutes = m => m < 1 ? 'under 1 min' : m < 60 ? `${Math.round(m)} min`
    : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`
