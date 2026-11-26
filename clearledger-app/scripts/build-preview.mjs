import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const dist = new URL('../dist/', import.meta.url)
const index = readFileSync(new URL('index.html', dist), 'utf8')
const script = index.match(/<script type="module" crossorigin src="(\/assets\/[^"]+)"><\/script>/)
const stylesheet = index.match(/<link rel="stylesheet" crossorigin href="(\/assets\/[^"]+)">/)
if (!script || !stylesheet) throw new Error('Run npm run build before packaging the standalone preview.')

const readAsset = path => readFileSync(new URL(path.slice(1), dist), 'utf8')
const output = index
  .replace(script[0], () => '<script type="module">' + readAsset(script[1]).replace(/<\/script/gi, '<\\/script') + '</script>')
  .replace(stylesheet[0], () => '<style>' + readAsset(stylesheet[1]) + '</style>')
const destination = process.argv[2] ? resolve(process.argv[2]) : new URL('ClearLedger-preview.html', dist)
writeFileSync(destination, output)
