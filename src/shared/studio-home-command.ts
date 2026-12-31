import { studioHomeFile } from './studio-home'

// Everything user-written is a JavaScript string literal inside one quoted shell
// argument, never shell or JavaScript source.
export function shellQuote(s: string) {
  return "'" + s.replaceAll("'", "'\\''") + "'"
}
export function scriptLiteral(text: string) {
  return JSON.stringify(text).replace(
    /['$\x60!]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}

/**
 * Replaces only the changed span, and only if the file still has the hash of `before`
 * at the point of use. Neither text includes a BOM; the script keeps an existing one.
 */
export function homePatchCommand(before: string, after: string, sha256: string) {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw Error('原文校验值无效')
  let start = 0
  const shared = Math.min(before.length, after.length)
  while (start < shared && before[start] === after[start]) start++
  let tail = 0
  while (
    tail < shared - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++
  const script =
    'const f=require("node:fs"),p="' +
    studioHomeFile +
    '",r=f.readFileSync(p,"utf8"),m=r[0]==="\\ufeff"?1:0,s=r.slice(m);' +
    'if(require("node:crypto").createHash("sha256").update(s).digest("hex")==="' +
    sha256 +
    '")f.writeFileSync(p,r.slice(0,m)+s.slice(0,' +
    start +
    ')+' +
    scriptLiteral(after.slice(start, after.length - tail)) +
    '+s.slice(' +
    (before.length - tail) +
    '));else throw Error("STUDIO_HOME.md changed, nothing written")'
  const command = 'node -e ' + shellQuote(script)
  if (command.length > 90000) throw Error('修改内容超过远程消息限制，请分次保存')
  return command
}
