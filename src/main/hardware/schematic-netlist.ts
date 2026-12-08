import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, extname, sep } from 'node:path'
import { ALTIUM_MAX_FILE_BYTES } from '../../shared/altium-preview'
import type { AltiumPreviewJob, ParsedAltiumPreview } from '../altium/altium-preview-parser'

const MAX_COMPONENTS = 2_000
const MAX_NETS = 2_000
const MAX_NOTES = 200

export interface SchematicNetlist {
  file: string
  scope: string
  components: Array<{
    designator: string
    comment?: string
    footprint?: string
    /** Other visible parameters drawn on the sheet, by name. */
    parameters?: Record<string, string>
    pins: Array<{ pin: string; name?: string; net: string }>
  }>
  nets: Array<{ name: string; named: boolean; aliases?: string[]; pins: string[] }>
  /** Free text drawn on the sheet (design notes, formulas), exactly as written. */
  notes: string[]
  warnings: string[]
}

/**
 * Structured, read-only facts of one Altium schematic sheet for the Agent: parts, every pin's
 * net and the sheet's notes. Uses the same disposable worker as the preview; never writes.
 */
export async function readSchematicNetlist(
  workspace: string,
  filePath: string,
  render: (job: AltiumPreviewJob) => Promise<ParsedAltiumPreview>,
): Promise<SchematicNetlist> {
  if (extname(filePath).toLowerCase() !== '.schdoc')
    throw new Error('只支持 Altium 原理图（.SchDoc）')
  // Resolve links on both sides so a symlink inside the workspace cannot point outside it.
  const [root, target] = await Promise.all([realpath(workspace), realpath(filePath)])
  if (!target.startsWith(root + sep)) throw new Error(`文件不在当前工作空间内: ${filePath}`)
  const info = await stat(target)
  if (!info.isFile()) throw new Error('不是文件')
  if (info.size > ALTIUM_MAX_FILE_BYTES) throw new Error('原理图超过 32 MB，无法读取')
  const bytes = new Uint8Array(await readFile(target))
  const result = await render({ bytes, fileName: basename(target), path: target })
  if (result.kind !== 'altium-drawing' || result.documentKind !== 'schematic')
    throw new Error('文件内容不是 Altium 原理图')
  const nets = result.nets ?? []
  const parts = result.board?.components ?? []
  const parameters = new Map<string, Record<string, string>>()
  const notes: string[] = []
  for (const text of result.texts ?? []) {
    const owner = text.owner
    if (owner?.kind === 'note') {
      if (notes.length < MAX_NOTES) notes.push(text.text)
    } else if (
      owner?.kind === 'component' &&
      owner.role === 'parameter' &&
      owner.name &&
      owner.name.toLowerCase() !== 'comment'
    ) {
      const entry = parameters.get(owner.designator) ?? {}
      entry[owner.name] = text.text
      parameters.set(owner.designator, entry)
    }
  }
  const pinsByPart = new Map<string, SchematicNetlist['components'][number]['pins']>()
  for (const net of nets)
    for (const pin of net.pins) {
      const list = pinsByPart.get(pin.designator) ?? []
      list.push({ pin: pin.pin, ...(pin.name ? { name: pin.name } : {}), net: net.name })
      pinsByPart.set(pin.designator, list)
    }
  const warnings = [...result.warnings]
  if (parts.length > MAX_COMPONENTS)
    warnings.push(`元件超过 ${MAX_COMPONENTS} 个，只列出前面的部分`)
  if (nets.length > MAX_NETS) warnings.push(`网络超过 ${MAX_NETS} 条，只列出前面的部分`)
  return {
    file: target,
    scope:
      '仅本页原理图：网络按导线、结点、网络标签和同名电源端口连通；不含跨页端口、图纸入口和总线。位号/参数取自源文件字段，不受图面文字重叠影响。',
    components: parts.slice(0, MAX_COMPONENTS).map((part) => {
      const extra = parameters.get(part.designator)
      return {
        designator: part.designator,
        ...(part.comment ? { comment: part.comment } : {}),
        ...(part.footprint ? { footprint: part.footprint } : {}),
        ...(extra ? { parameters: extra } : {}),
        pins: (pinsByPart.get(part.designator) ?? []).sort((a, b) =>
          a.pin.localeCompare(b.pin, undefined, { numeric: true }),
        ),
      }
    }),
    nets: nets.slice(0, MAX_NETS).map((net) => ({
      name: net.name,
      named: net.named,
      ...(net.aliases?.length ? { aliases: net.aliases } : {}),
      pins: net.pins.map((pin) => `${pin.designator}.${pin.pin}`),
    })),
    notes,
    warnings,
  }
}
