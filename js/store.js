// Books live in IndexedDB on this device. Nothing is ever uploaded.
let dbPromise
const open = () => dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('folio', 1)
    req.onupgradeneeded = () => {
        const db = req.result
        db.createObjectStore('books', { keyPath: 'id' }) // metadata and progress
        db.createObjectStore('files') // id -> ArrayBuffer
        db.createObjectStore('covers') // id -> { type, data }
    }
    req.onsuccess = () => {
        const db = req.result
        // iOS can drop the connection while the app is suspended
        db.onclose = () => dbPromise = null
        db.onversionchange = () => { db.close(); dbPromise = null }
        resolve(db)
    }
    req.onerror = () => { dbPromise = null; reject(req.error) }
})

const run = async (stores, mode, f) => {
    let db = await open()
    let tx
    try {
        tx = db.transaction(stores, mode)
    } catch (e) {
        if (e.name !== 'InvalidStateError') throw e
        dbPromise = null
        db = await open()
        tx = db.transaction(stores, mode)
    }
    return new Promise((resolve, reject) => {
        const req = f(tx)
        tx.oncomplete = () => resolve(req?.result)
        tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Storage failed'))
    })
}

export const listBooks = () => run(['books'], 'readonly', tx => tx.objectStore('books').getAll())
export const getBook = id => run(['books'], 'readonly', tx => tx.objectStore('books').get(id))
export const getFile = id => run(['files'], 'readonly', tx => tx.objectStore('files').get(id))
export const getCover = id => run(['covers'], 'readonly', tx => tx.objectStore('covers').get(id))

export const addBook = (book, file, cover) => run(['books', 'files', 'covers'], 'readwrite', tx => {
    tx.objectStore('books').put(book)
    tx.objectStore('files').put(file, book.id)
    if (cover) tx.objectStore('covers').put(cover, book.id)
})

// Read and write in one transaction, so quick successive saves can't clobber
// each other and a deleted book is never brought back.
export const updateBook = (id, patch) => run(['books'], 'readwrite', tx => {
    const store = tx.objectStore('books')
    const req = store.get(id)
    req.onsuccess = () => { if (req.result) store.put({ ...req.result, ...patch }) }
})

export const deleteBook = id => run(['books', 'files', 'covers'], 'readwrite', tx => {
    for (const s of ['books', 'files', 'covers']) tx.objectStore(s).delete(id)
})
