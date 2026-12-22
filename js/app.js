import { $, toast } from './ui.js'
import * as library from './library.js'
import * as reader from './reader.js'
import * as look from './look.js'

const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches
const iOS = 'standalone' in navigator && navigator.maxTouchPoints > 0
$('install').hidden = standalone || !iOS

// pinching must never zoom the app itself
document.addEventListener('gesturestart', e => e.preventDefault())

library.init(reader.open)
reader.init(library.render)
look.init()

const offline = async () => {
    const status = $('offline')
    if (!('serviceWorker' in navigator)) {
        status.textContent = 'This browser can’t keep Folio for offline use.'
        return
    }
    // true while a new version is replacing one that was already running
    let updating = false
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (updating) location.reload() })
    // worth saying once, on the first launch; after that only problems matter
    const known = !!navigator.serviceWorker.controller
    status.textContent = known ? '' : 'Saving Folio for offline use…'
    try {
        const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
        const offer = () => {
            if (!reg.waiting || !navigator.serviceWorker.controller) return
            toast('A new version of Folio is ready', { label: 'Update', sticky: true, run: () => {
                updating = true
                reg.waiting?.postMessage('update')
            } })
        }
        const watch = worker => worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed') offer()
            if (worker.state === 'redundant' && !reg.active)
                status.textContent = 'Couldn’t save Folio for offline use. Reopen it with a connection.'
        })
        watch(reg.installing)
        reg.addEventListener('updatefound', () => watch(reg.installing))
        offer()
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') reg.update().catch(() => {})
        })
        await navigator.serviceWorker.ready
        if (!known) status.textContent = 'Ready to use offline'
    } catch (e) {
        // with the source gone or no connection, the installed copy carries on
        console.warn(e)
        if (!navigator.serviceWorker.controller)
            status.textContent = 'Couldn’t save Folio for offline use. Reopen it with a connection.'
    }
}
offline()

await library.render().catch(e => {
    console.error(e)
    toast('Folio can’t reach its storage. Close and reopen the app.')
})
// iOS often closes apps in the background, so return to the open book
const last = localStorage.getItem('folio-open')
if (last) reader.open(last)
