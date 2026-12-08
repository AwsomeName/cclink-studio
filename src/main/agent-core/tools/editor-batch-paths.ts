import { editorMkdirSchema, editorMoveSchema } from '../../../shared/ipc/editor-schema'

export function editorBatchPaths(name: string, input: unknown): string[] {
  const bare = name.split('__').at(-1)
  if (bare === 'editor_mkdir') return editorMkdirSchema.safeParse(input).data?.paths ?? []
  if (bare === 'editor_move')
    return (
      editorMoveSchema
        .safeParse(input)
        .data?.moves.flatMap((move) => [move.sourcePath, move.targetPath]) ?? []
    )
  return []
}
