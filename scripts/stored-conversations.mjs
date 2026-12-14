// Conversations live one file each (ADR 0057). Smoke scripts read and seed them through here.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const unreadable = () => null

async function inDirectory(directory, id) {
  for (const name of await readdir(directory).catch(() => [])) {
    if (!name.endsWith('.json')) continue
    const path = join(directory, name)
    const file = await readFile(path, 'utf8').then(JSON.parse).catch(unreadable)
    if (file?.conversationId === id) return { path, file, conversation: file.conversation }
  }
  return null
}

/** Find a conversation under the profile's central store; `workspaceId` names its workspace. */
export async function findCentralConversation(profile, id) {
  const root = join(profile, 'workspace-conversations')
  for (const workspaceId of await readdir(root).catch(() => [])) {
    const hit = await inDirectory(join(root, workspaceId), id)
    if (hit) return { ...hit, workspaceId }
  }
  return null
}

/** Find a conversation stored in a project's own state directory. */
export async function findProjectConversation(stateDir, id) {
  for (const entry of await readdir(stateDir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue
    const hit = await inDirectory(join(stateDir, entry.name), id)
    if (hit) return hit
  }
  return null
}

export async function saveStoredConversation({ path, file }) {
  await writeFile(path, JSON.stringify(file))
}
