import { join } from 'node:path'
import { z } from 'zod'
import type { WorkspaceTaskDefinition } from '../../shared/ipc/personal-app'
import { digest, safeRead } from './personal-project'

const title = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[\p{L}\p{N} _·().（）-]+$/u)
const files = z.number().int().min(0).max(50000)
export const ignoredTaskDirectories = new Set(['node_modules', 'dist', 'build', 'out', 'coverage'])
const directory = z
  .string()
  .max(160)
  .refine((value) =>
    value
      .split('/')
      .every(
        (part) =>
          !ignoredTaskDirectories.has(part) &&
          /^[\p{L}\p{N}_-][\p{L}\p{N} _.\-]*$/u.test(part) &&
          !/[. ]$/.test(part),
      ),
  )
const check = z
  .object({
    name: title,
    directory: directory.optional(),
    suffixes: z
      .array(z.string().regex(/^\.[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,30}$/))
      .min(1)
      .max(12)
      .optional(),
    minFiles: files.optional(),
    maxFiles: files.optional(),
    maxBytes: z.number().int().nonnegative().safe().optional(),
  })
  .strict()
  .refine((rule) => (rule.minFiles ?? 0) <= (rule.maxFiles ?? 50000))
const distinct = (values: string[]) => new Set(values).size === values.length
const task = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
    name: title,
    trackChanges: z.boolean().optional(),
    checks: z
      .array(check)
      .min(1)
      .max(12)
      .refine((rows) => distinct(rows.map((r) => r.name))),
  })
  .strict()
const report = z.strictObject({
  id: z.literal('test-quality'),
  name: z.literal('生成测试质量报告'),
  operation: z.literal('tests.quality'),
})
const manifest = z
  .object({
    schemaVersion: z.literal(1),
    tasks: z
      .array(z.union([task, report]))
      .max(16)
      .refine((rows) => distinct(rows.map((r) => r.id)) && distinct(rows.map((r) => r.name))),
  })
  .strict()

const revision = z.string().regex(/^[a-f0-9]{64}$/)
export { revision as taskRevisionSchema }
export const snapshotSchema = z
  .union([task.extend({ revision }), report.extend({ revision, checks: z.tuple([]) })])
  .transform((entry): WorkspaceTaskDefinition => entry)
export const taskIdSchema = task.shape.id

// The business operation is fixed by the signed service. A directory is
// matched as a prefix of a relative name, never passed to any filesystem call.
export async function workspaceTasks(
  root: string,
): Promise<{ definitions: WorkspaceTaskDefinition[]; issue?: string }> {
  const file = 'studio.tasks.json'
  let value: unknown
  try {
    const text = await safeRead(join(root, file), 64 * 1024)
    if (text === null) return { definitions: [] }
    value = JSON.parse(text)
  } catch {
    return {
      definitions: [],
      issue: file + ' 读取失败，请检查 JSON 格式、文件大小（最多 64 KiB）和链接。',
    }
  }
  const parsed = manifest.safeParse(value)
  if (!parsed.success) {
    const path = parsed.error.issues[0].path.join('.')
    return {
      definitions: [],
      issue: file + (path ? ' 的 ' + path : '') + ' 声明无效，请检查版本、字段、范围和重复项。',
    }
  }
  return {
    definitions: parsed.data.tasks.map((item) => ({
      ...('operation' in item ? { ...item, checks: [] } : item),
      revision: digest(JSON.stringify(item)),
    })),
  }
}
