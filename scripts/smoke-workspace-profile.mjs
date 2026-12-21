import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// A startup preference selects a registered project. It cannot grant access to a directory.
export async function seedWorkspaceProfile(profile, path, fixedSpaces) {
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        fixture: {
          workspaceKey: path,
          workspacePath: path,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
      fixedSpaces,
    }),
  )
}

// Offline CodexHost activation restores an existing project-strip entry.
export async function rememberOfflineProject(page, ref) {
  await page.evaluate(async (ref) => {
    const { useOpenProjectsStore } = await import('/src/stores/open-projects-store.ts')
    const { flushPendingWorkspaceSectionWrites } = await import('/src/utils/workspace-state.ts')
    useOpenProjectsStore.getState().addRemoteProject(ref)
    await flushPendingWorkspaceSectionWrites('projectStrip', null, null)
  }, ref)
}
