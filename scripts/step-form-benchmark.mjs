// Local-only benchmark. Supply a single-solid STEP and a JSON OuterForm via the environment.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, copyFile, readFile, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
const source = process.env.CCLINK_FORM_STEP
const form = JSON.parse(process.env.CCLINK_FORM_LINKED ?? 'null')
assert(
  source && form && process.env.DIARY_BUILD,
  'Set CCLINK_FORM_STEP, CCLINK_FORM_LINKED and DIARY_BUILD',
)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-form-perf-')))
let s
try {
  s = await makeHome(root, 'studio', { launchTimeout: 60000 })
  const project = join(s.home, 'test')
  await mkdir(join(project, '.cclink-studio'), { recursive: true })
  await writeFile(
    join(project, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify({ version: 1, name: '试配验证', type: 'general' }),
  )
  const original = join(project, 'source.step')
  await copyFile(source, original)
  const before = hash(await readFile(original))
  await writeFile(
    join(s.profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
    }),
  )
  await writeFile(
    join(s.profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        smoke: {
          workspaceKey: project,
          workspacePath: project,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  const page = await s.launch({
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: join(root, 'codex'),
    CCLINK_FORM_STEP: '',
    CCLINK_FORM_LINKED: '',
  })
  let editMs = 0
  const invoke = async (input) => {
    const start = performance.now()
    const result = await page.evaluate(async (req) => {
      const res = await window.cclinkStudio.cad.designStep(req)
      if (!res.success) throw Error(res.error)
      // Exclude large previews from the Playwright observation channel.
      return Object.fromEntries(
        Object.entries(res.data).filter(([key]) => !['stl', 'reference', 'parts'].includes(key)),
      )
    }, input)
    const elapsed = performance.now() - start
    if (input.kind.startsWith('form')) editMs += elapsed
    console.log(input.kind, Math.round(elapsed), 'ms')
    return result
  }
  const inspected = await invoke({ kind: 'inspectAssembly', path: original })
  assert.equal(inspected.hash, before)
  const { path } = await invoke({
    kind: 'import',
    path: original,
    setup: {
      title: '实测',
      goal: '核对',
      assembly: [
        {
          path: 'source.step',
          solid: 0,
          rotation: [0, 0, 0],
          offset: [0, 0, 0],
          role: 'target',
          hash: before,
        },
      ],
    },
  })
  const readTask = () =>
    page.evaluate(
      async (p) => (await window.cclinkStudio.cad.designStep({ kind: 'readDesign', path: p })).data,
      path,
    )
  const task = await readTask()
  const dir = join(
    project,
    task.document.properties.resources.find((x) => x.access === 'write').path,
  )
  const previewHash = hash(await readFile(join(dir, 'model.stl')))
  const req = { form, path, expectedHash: task.hash, previewHash, resume: false }
  const run = async (req) => {
    const draft = await invoke({ kind: 'formDraft', ...req })
    const cad = await invoke({ kind: 'formCad', ...req, draft: draft.proof })
    console.log('readback', JSON.stringify(cad.report))
    assert(Math.abs(cad.report.rise - req.form.rise) < 0.01)
    if (req.form.fit) {
      assert.equal(cad.report.pocket.overlapAfter, 0)
      assert.equal(cad.report.pocket.depth, req.form.fit.depth)
      assert(cad.report.pocket.wall >= req.form.fit.minWall)
    }
    return { draft: draft.proof, proof: cad.proof }
  }
  const first = await run(req)
  if (process.argv.includes('--repeat')) {
    const initial = editMs
    editMs = 0
    assert.deepEqual(await run(req), first)
    console.log('unchanged preview', Math.round(editMs), 'ms')
    editMs = initial
  }
  const saved = await invoke({ kind: 'formSave', ...req, ...first })
  console.log('preview + rebuild + save', Math.round(editMs), 'ms')
  editMs = 0
  assert.equal(saved.file, 'V2.step')
  assert.equal(saved.hash, hash(await readFile(join(dir, 'V2.step'))))
  assert.equal(saved.hash, hash(await readFile(join(dir, 'model.step'))))
  const nextDepth = process.argv.find((s) => s.startsWith('--depth='))?.split('=')[1]
  const nextRise = process.argv.find((s) => s.startsWith('--rise='))?.split('=')[1]
  if (nextDepth || nextRise) {
    const depth = nextDepth ? Number(nextDepth) : form.fit?.depth
    const rise = nextRise ? Number(nextRise) : form.rise
    assert(
      form.fit &&
        Number.isFinite(depth) &&
        Number.isFinite(rise) &&
        (rise !== form.rise || depth !== form.fit.depth),
    )
    const next = {
      ...req,
      form: { ...form, rise, fit: { ...form.fit, depth } },
      resume: true,
      previewHash: hash(await readFile(join(dir, 'model.stl'))),
      expectedHash: (await readTask()).hash,
    }
    const second = await run(next)
    assert.notEqual(second.proof, first.proof)
    const update = await invoke({ kind: 'formSave', ...next, ...second })
    console.log('adjust + rebuild + save', Math.round(editMs), 'ms')
    assert.equal(update.file, 'V3.step')
    assert.notEqual(update.hash, saved.hash)
    assert.equal(update.hash, hash(await readFile(join(dir, update.file))))
    assert.equal(update.hash, hash(await readFile(join(dir, 'model.step'))))
    assert.equal(saved.hash, hash(await readFile(join(dir, saved.file))))
  }
  assert.equal(hash(await readFile(original)), before)
  assert.equal(hash(await readFile(source)), before)
  const revision = JSON.parse(await readFile(join(dir, 'revision.json'), 'utf8'))
  assert(revision.measurements.valid && revision.measurements.solidCount === 1)
  console.log('PASS', revision.engine, JSON.stringify(revision.measurements))
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
