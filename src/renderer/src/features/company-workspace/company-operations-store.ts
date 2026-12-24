import {
  foldOperations,
  operationsDir,
  parseOperationEvent,
  type OperationEvent,
  type OperationState,
} from './company-operations-model'

type NewEvent = OperationEvent extends infer E
  ? E extends { id: string; at: string }
    ? Omit<E, 'id' | 'at'>
    : never
  : never

export async function loadOperations(
  workspacePath: string,
  publicationId: string,
): Promise<OperationState> {
  const dir = operationsDir(workspacePath, publicationId)
  let entries: Array<{ name: string; path: string; type: string }> = []
  try {
    entries = await window.cclinkStudio.fs.readDir(dir)
  } catch {
    return foldOperations([]) // directory not created yet
  }
  const events: OperationEvent[] = []
  for (const entry of entries) {
    if (entry.type !== 'file' || !entry.name.endsWith('.json')) continue
    try {
      const file = await window.cclinkStudio.fs.readFile(entry.path)
      if (file.encoding !== 'utf-8') continue
      const event = parseOperationEvent(file.content)
      if (event) events.push(event)
    } catch {
      /* unreadable event is skipped, never fabricated */
    }
  }
  return foldOperations(events)
}

/** Appends one event file; exclusive creation (expectedHash null) means nothing is overwritten. */
export async function appendOperation(
  workspacePath: string,
  publicationId: string,
  event: NewEvent,
): Promise<void> {
  const at = new Date().toISOString()
  const id = crypto.randomUUID()
  const dir = operationsDir(workspacePath, publicationId)
  await window.cclinkStudio.fs.mkdir(dir) // recursive, idempotent
  const result = await window.cclinkStudio.fs.saveTextDocument({
    filePath: `${dir}/${at.replace(/[:.]/gu, '-')}-${id}.json`,
    content: JSON.stringify({ ...event, id, at }),
    expectedHash: null,
  })
  if (result.status !== 'saved') throw new Error('运营记录保存冲突，请重试')
}
