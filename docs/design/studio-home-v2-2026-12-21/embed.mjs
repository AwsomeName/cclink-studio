// Pack the exact Markdown for file:// previews without a server.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
const base = dirname(fileURLToPath(import.meta.url))
const html = resolve(base, 'index.html')
const raw = readFileSync(resolve(base, 'STUDIO_HOME.md'), 'utf8')
const body = readFileSync(html, 'utf8')
if (/<\/script/i.test(raw) || Buffer.byteLength(raw) > 131072) throw Error('样例无法安全内嵌')
const marker = '<script id="sample" type="text/plain">'
const start = body.indexOf(marker) + marker.length
const end = body.indexOf('</script>', start)
if (start < marker.length || end < start) throw Error('未找到原型数据区')
const packed = body.slice(0, start) + raw + body.slice(end)
const paths = [...raw.matchAll(/\]\(([^)]+)\)/g)]
  .map((m) => m[1])
  .filter((s) => !s.startsWith('https://'))
for (const path of paths) {
  if (
    !/^[a-zA-Z0-9_./-]+$/.test(path) ||
    path.startsWith('/') ||
    path.split('/').includes('..') ||
    !existsSync(resolve(base, '../../..', path))
  )
    throw Error('请检查资料路径 ' + path)
}
if (process.argv.includes('--check')) {
  if (body !== packed) throw Error('样例变更后请执行 node embed.mjs')
} else if (body !== packed) writeFileSync(html, packed)
console.log('已核对内嵌原文及 ' + paths.length + ' 处本地引用')
