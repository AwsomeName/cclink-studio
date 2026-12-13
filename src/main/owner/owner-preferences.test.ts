import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  OwnerPreferences,
  ownerFixedFailure,
  ownerRuntimePlan,
  ownerRuntimeReason,
} from './owner-preferences'
import { ownerPreferenceUpdate } from '../../shared/ipc/owner-preferences'

describe('OwnerPreferences', () => {
  let dir: string, picked: string | undefined, prefs: OwnerPreferences
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'owner-prefs-')))
    await mkdir(join(dir, 'personal'))
    await mkdir(join(dir, 'research-out'))
    await mkdir(join(dir, 'notes'))
    prefs = new OwnerPreferences(
      join(dir, 'registry'),
      async () => picked,
      async () => 2,
    )
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('keeps preference defaults and has no save location (ADR 0053)', async () => {
    const view = await prefs.get()
    expect(view.sources).toEqual({ github: true, docs: true, thirdParty: false })
    expect(view).not.toHaveProperty('saveLocation')
  })

  it('keeps a slot order and fixed mode per work type, reading old kinds as local slots', async () => {
    expect((await prefs.get()).runtimes).toEqual({
      coordinate: ['local/claude-code', 'local/codex'],
      research: ['local/codex', 'local/claude-code'],
    })
    expect((await prefs.get()).runtimeFixed).toEqual({ coordinate: false, research: false })
    // Old preference files and callers wrote runtime kinds.
    const view = await prefs.update(
      ownerPreferenceUpdate.parse({
        runtimes: { coordinate: ['codex'], research: ['claude-code', 'codex'] },
      }),
    )
    expect(view.runtimes.coordinate).toEqual(['local/codex'])
    await prefs.update({ runtimeFixed: { coordinate: false, research: true } })
    expect(await prefs.runtimeOrder('research')).toEqual({
      slots: ['local/claude-code', 'local/codex'],
      fixed: true,
    })
    // On disk this computer's slots stay runtime kinds, so an older Studio can still read them.
    const onDisk = JSON.parse(await readFile(join(dir, 'registry', 'preferences.json'), 'utf8'))
    expect(onDisk.runtimes).toEqual({ coordinate: ['codex'], research: ['claude-code', 'codex'] })
    expect(() =>
      ownerPreferenceUpdate.parse({
        runtimes: { coordinate: ['codex', 'local/codex'], research: [] },
      }),
    ).toThrow()
    // ADR 0043 §4: slots on an external host have no Studio tools and cannot be saved.
    await expect(
      prefs.update({
        runtimes: { coordinate: ['codexhost:mac-a/claude-code'], research: ['local/codex'] },
      }),
    ).rejects.toThrow(/需要 Studio 工具/)
  })

  it('keeps pin, Bot and global runtime choices independent', async () => {
    const pref = await prefs.runtimeOrder('research', {
      researchFirst: 'local/antigravity',
      researchBackups: ['local/codex'],
      researchFixed: false,
    })
    expect(ownerRuntimePlan('research', pref).order).toEqual(['agy', 'codex'])
    expect(ownerRuntimePlan('research', pref, 'local/claude-code').order).toEqual(['claude-code'])
    expect((await prefs.runtimeOrder('research')).slots[0]).toBe('local/codex')
  })

  it('plans fallback, fixed and pinned selection and explains each', () => {
    const pref = { slots: ['local/claude-code', 'local/codex'], fixed: false }
    const auto = ownerRuntimePlan('research', pref)
    expect(auto).toMatchObject({ order: ['claude-code', 'codex'], fixed: false })
    expect(ownerRuntimeReason('research', auto, 'claude-code')).toBe(
      '检索取证首选 Claude Code · Studio 内置',
    )
    expect(ownerRuntimeReason('coordinate', auto, 'codex')).toBe(
      '统筹首选 Claude Code · Studio 内置 未就绪，按顺序改用 Codex · 本机',
    )
    const fixed = ownerRuntimePlan('research', { ...pref, fixed: true })
    expect(fixed).toMatchObject({ order: ['claude-code'], fixed: true, pinned: false })
    expect(ownerFixedFailure('research', fixed, '未配置 Key')).toBe(
      '检索取证已固定使用 Claude Code · Studio 内置，不回落到其他算力位。它现在不可用：未配置 Key',
    )
    const pinned = ownerRuntimePlan('coordinate', pref, 'local/codex')
    expect(pinned).toMatchObject({ order: ['codex'], fixed: true, pinned: true })
    expect(ownerRuntimeReason('coordinate', pinned, 'codex')).toBe(
      '这件交办指定统筹使用 Codex · 本机',
    )
    expect(() => ownerRuntimePlan('coordinate', pref, 'codexhost:mac-a/claude-code')).toThrow(
      /需要 Studio 工具/,
    )
    // A fixed first slot that Studio cannot run is refused, not skipped for the next one.
    expect(() =>
      ownerRuntimePlan('research', {
        slots: ['codexhost:mac-a/codex', 'local/codex'],
        fixed: true,
      }),
    ).toThrow(/需要 Studio 工具/)
  })

  it('drops save locations from preference files written before ADR 0053', async () => {
    await mkdir(join(dir, 'registry'))
    const output = {
      id: '00000000-0000-4000-8000-000000000001',
      purpose: 'output',
      label: 'research-out',
      path: join(dir, 'research-out'),
      dev: 1,
      ino: 1,
      registeredAt: 1,
    }
    const reference = {
      ...output,
      id: '00000000-0000-4000-8000-000000000002',
      purpose: 'reference',
    }
    await writeFile(
      join(dir, 'registry', 'preferences.json'),
      JSON.stringify({
        version: 1,
        roots: [output, reference],
        defaultParentId: output.id,
        sources: { github: true, docs: true, thirdParty: false },
        reminders: { topbarCount: true },
      }),
    )
    const view = await prefs.get()
    expect(view.roots.map((r) => r.id)).toEqual([reference.id])
    await prefs.update({ webLimit: 9 })
    const onDisk = JSON.parse(await readFile(join(dir, 'registry', 'preferences.json'), 'utf8'))
    expect(onDisk).not.toHaveProperty('defaultParentId')
    expect(onDisk.roots).toHaveLength(1)
  })

  it('registers reference directories without granting them, and counts grants', async () => {
    picked = join(dir, 'notes')
    const view = (await prefs.register('reference'))!
    expect(view.roots).toMatchObject([{ purpose: 'reference', label: 'notes', grantedAffairs: 2 }])
    expect((await prefs.reference(view.roots[0].id)).path).toBe(picked)
    expect((await prefs.remove(view.roots[0].id)).roots).toEqual([])
  })

  it('returns null when the picker is cancelled and stores source preferences', async () => {
    picked = undefined
    expect(await prefs.register('reference')).toBeNull()
    const view = await prefs.update({ sources: { github: true, docs: false, thirdParty: true } })
    expect(view.sources).toEqual({ github: true, docs: false, thirdParty: true })
  })
})
