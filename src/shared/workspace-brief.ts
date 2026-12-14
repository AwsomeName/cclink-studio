import { z } from 'zod'

export const workspaceBriefMaxBytes = 16 * 1024
export const workspaceBriefPath = '.cclink-studio/workspace-brief.json'
export function isWorkspaceBriefPath(path: string) {
  return path === workspaceBriefPath || path.endsWith('/' + workspaceBriefPath)
}
export const workspaceBriefFactSchema = z
  .object({
    id: z.string().min(1).max(36),
    label: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[^\r\n]+$/),
    value: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .regex(/^[^\r\n]+$/),
  })
  .strict()
export const workspaceBriefSchema = z
  .object({
    version: z.literal(1),
    summary: z
      .string()
      .trim()
      .max(300, '请将说明控制在 300 字以内。')
      .refine(
        (value) => !value.includes('\r') && value.split('\n').length <= 2,
        '说明最多换行一次。',
      )
      .refine(
        (value) => !/^(?:#{1,6}\s|[-*+]\s|\x60{3}|!\[)/m.test(value),
        '请用纯文本填写说明，行首不能使用 Markdown 标题、列表、代码块或图片标记。',
      ),
    facts: z
      .array(workspaceBriefFactSchema)
      .max(10)
      .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
  })
  .strict()
export type WorkspaceBrief = z.infer<typeof workspaceBriefSchema>
export const saveBriefSchema = z
  .object({
    workspacePath: z.string(),
    brief: workspaceBriefSchema,
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    expectedGitMode: z.enum(['non-git', 'git-local', 'git-tracked', 'project-sync']),
    tracked: z.boolean(),
  })
  .strict()
export type SaveBrief = z.infer<typeof saveBriefSchema>
export interface WorkspaceBriefSnapshot {
  workspaceKey: string
  displayPath?: string
  brief: WorkspaceBrief | null
  resolvedPaths: Record<string, 'file' | 'dir'>
  revision: string | null
  gitMode: 'non-git' | 'git-local' | 'git-tracked' | 'project-sync' | 'remote-readonly'
  status: 'saved' | 'missing' | 'invalid' | 'unavailable'
  error?: string
}
