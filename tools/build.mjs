// Writes sw.js with the list of files to keep offline. Run after every change:
//   node tools/build.mjs
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])
const files = ['index.html', 'manifest.webmanifest', ...['css', 'js', 'fonts', 'icons', 'vendor'].flatMap(walk)]
    .filter(f => /\.(html|webmanifest|css|js|woff2|png|wasm|pfb|ttf)$/.test(f)).sort()
const worker = readFileSync('tools/sw.template.js', 'utf8')
const hash = createHash('sha256').update(worker)
for (const f of files) hash.update(f).update(readFileSync(f))
const version = hash.digest('hex').slice(0, 12)
writeFileSync('sw.js', worker.replace("'__VERSION__'", `'${version}'`)
    .replace('[/* __FILES__ */]', JSON.stringify(files, null, 4)))
console.log(`sw.js: ${files.length} files, version ${version}`)
