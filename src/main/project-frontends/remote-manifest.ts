import { randomUUID } from 'node:crypto'
import {
  frontendFile,
  frontendLimit,
  frontendManifest,
  type FrontendEntry,
} from '../../shared/ipc/project-frontends'
import { shellQuote, scriptLiteral } from '../../shared/studio-home-command'
import { fileHash } from '../fs/project-file-source'
import type { RemoteProjectFiles } from '../fs/remote-project-files'

export function parseManifest(raw: Buffer | null) {
  if (!raw)
    return { entries: [] as FrontendEntry[], revision: null, original: [] as FrontendEntry[] }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw))
    const { entries } = frontendManifest.parse(value)
    return { entries, revision: fileHash(raw), original: value.entries as FrontendEntry[] }
  } catch {
    throw Error('frontends.json 无效或不可读，已保留原文件')
  }
}

export async function readRemoteManifest(source: RemoteProjectFiles, signal: AbortSignal) {
  const access = await source.access(signal)
  if (!access.online || !access.canList || !access.canReadText)
    throw Error(access.reason || '当前连接不支持读取远程清单')
  // Require a complete listing even for absence. A failed stat/read cannot establish absence.
  const group = await source.readGroup(
    async (batch) => {
      const nodes = await source.directory('.cclink-studio', batch)
      const node = nodes.find((n) => n.name === 'frontends.json')
      if (!node) return { files: [] }
      if (node.type !== 'file' || (node.size ?? 0) > frontendLimit)
        throw Error('清单必须是 512 KB 内的普通文件')
      return { files: [{ path: frontendFile, maxBytes: frontendLimit, size: node.size }] }
    },
    frontendLimit,
    signal,
  )
  return {
    ...parseManifest(group.get(frontendFile) ?? null),
    writeReason: access.canUseAgent ? undefined : '当前连接不支持远端会话，暂时只能查看',
  }
}

// Send only the changed entries. Keep unrelated names and URLs out of the conversation.
// Both sides serialize the same verified originals plus the delta, including the final LF.
export function manifestCommand(
  before: ReturnType<typeof parseManifest>,
  entries: FrontendEntry[],
  removed?: string,
) {
  const marker = randomUUID()
  const retained = before.original.filter((e) => e.id !== removed)
  const add = entries.slice(retained.length)
  const next = JSON.stringify({ version: 1, entries: [...retained, ...add] }, null, 2) + '\n'
  if (Buffer.byteLength(next) > frontendLimit) throw Error('清单超过 512 KB')
  const hash = fileHash(next)
  const original = before.revision
  const delta = scriptLiteral(JSON.stringify({ removed, add }))
  // Existing files use optimistic concurrency: the last check and rename are not a single CAS.
  const script = `
const f=require("node:fs"),c=require("node:crypto"),d=".cclink-studio",p="${frontendFile}",t=p+".${marker}.tmp";
const old=${JSON.stringify(original)},hash=b=>c.createHash("sha256").update(b).digest("hex");
function check(){
 if(!f.lstatSync(d).isDirectory())throw Error("invalid directory");
 const s=f.lstatSync(p,{throwIfNoEntry:false});
 if(s&&(!s.isFile()||s.nlink!==1||s.size>${frontendLimit}))throw Error("invalid file");
 const b=s?f.readFileSync(p):null;
 if((b?hash(b):null)!==old)throw Error("frontends.json changed");
 return b
}
if(!f.lstatSync(d,{throwIfNoEntry:false}))f.mkdirSync(d);
const b=check(),{removed,add}=JSON.parse(${delta}),a=b?JSON.parse(b.toString("utf8")).entries:[];
const data=JSON.stringify({version:1,entries:a.filter(e=>e.id!==removed).concat(add)},null,2)+"\\n";
if(hash(data)!=="${hash}")throw Error("unexpected content");
f.writeFileSync(t,data,{flag:"wx",mode:384});
try{check();if(old===null)f.linkSync(t,p);else f.renameSync(t,p)}
finally{f.rmSync(t,{force:true})}`
  const text =
    '在当前项目根目录原样执行以下命令一次，更新前端清单。数据均为字面量。若冲突或失败请停止，不要改用其他方式写入，不修改其他文件，不提交 Git。\n\nnode -e ' +
    shellQuote(script) +
    '\n\n编号：' +
    marker
  return {
    plan: { scope: 'frontend' as const, marker, files: [{ path: frontendFile, original, hash }] },
    text,
  }
}
