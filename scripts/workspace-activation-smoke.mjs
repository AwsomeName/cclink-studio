import { seedWorkspaceProfile } from './smoke-workspace-profile.mjs'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
let failures = 0
for (const mode of ['deny', 'disk', 'pause']) {
  const directory = await mkdtemp(join(tmpdir(), 'active-check-'))
  const studio = createDevelopmentSmoke(import.meta.url, {
    directory,
    scenario: 'active-check',
  })
  try {
    const a = join(studio.home, 'A'),
      profile = join(directory, 'user-data')
    await Promise.all([a, profile].map((path) => mkdir(path)))
    await writeFile(
      join(profile, 'settings.json'),
      JSON.stringify({
        componentSetupPageSeenVersion: 99,
        startupWorkspaceTarget: 'resume',
        lastWorkspacePath: a,
        recentWorkspacePaths: [a],
      }),
    )
    await seedWorkspaceProfile(profile, a)
    const { page, fixture } = await studio.launch()
    await page.locator('.project-strip-item.active').first().waitFor()
    const read = async () => {
      const state = await fixture('scenario:read')
      const renderer = await page.evaluate(async () => {
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        const { activeWorkspaceRef, generation, committing } = useWorkspaceStore.getState()
        return {
          ui: activeWorkspaceRef.path,
          tree: useFsStore.getState().workspacePath,
          uiGeneration: generation,
          committing,
        }
      })
      return { ...renderer, ...state }
    }
    const settle = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(1))),
          ),
      )
    await settle()
    const initial = await read()
    if (
      initial.ui !== a ||
      initial.main !== a ||
      initial.files !== a ||
      initial.browser !== a ||
      initial.tree !== a ||
      initial.uiGeneration !== initial.generation
    )
      throw Error('unexpected startup ' + JSON.stringify(initial))
    await fixture('scenario:' + mode)
    const switching = page.evaluate(async () => {
      const { openResearchBoard } = await import('/src/features/project-hub/navigation.ts')
      try {
        return (await openResearchBoard()) ? 'opened' : 'cancelled'
      } catch (e) {
        return e.message
      }
    })
    if (mode === 'pause') {
      for (let i = 0; i < 120 && !(await fixture('scenario:read')).hits; i++) await settle()
      await page.evaluate(async () =>
        (await import('/src/utils/workspace-transition.ts')).beginWorkspaceRuntimeTransition(),
      )
      await fixture('scenario:release')
    }
    const result = await switching
    await settle()
    const state = await read()
    const rejected = mode === 'deny'
    const target = rejected ? a : state.hub
    const ok =
      state.hits === (mode === 'disk' ? 2 : 1) &&
      !!target &&
      !!state.hub &&
      state.hub !== a &&
      (rejected ? result !== 'opened' : result === 'opened') &&
      [state.ui, state.main, state.files, state.tree, state.browser].every(
        (path) => path === target,
      ) &&
      !state.committing &&
      state.uiGeneration === state.generation &&
      state.generation === initial.generation + (rejected ? 0 : 1)
    console.log(
      'PROBE',
      mode,
      ok ? 'PASS' : 'FAIL',
      result,
      JSON.stringify(state, (_, v) => (typeof v === 'string' ? basename(v) : v)),
    )
    if (!ok) failures++
    // A refused activation must not consume the next valid selection.
    await fixture('scenario:clear')
    const returned = await page.evaluate(async () => {
      const { openResearchBoard, returnFromResearchBoard } =
        await import('/src/features/project-hub/navigation.ts')
      if (!(await openResearchBoard())) return false
      await returnFromResearchBoard()
      return true
    })
    await settle()
    const back = await read()
    if (
      !returned ||
      ![back.ui, back.main, back.tree, back.files, back.browser].every((path) => path === a) ||
      back.uiGeneration !== back.generation
    )
      throw Error('return to A failed: ' + JSON.stringify(back))
  } finally {
    try {
      await studio.stop()
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
if (failures) process.exitCode = 1
