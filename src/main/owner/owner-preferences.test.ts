import { mkdir, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises'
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
      async () => join(dir, 'personal'),
      async () => picked,
      async () => 2,
    )
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('defaults new affairs to 我的空间/Owner 事务 and keeps preference defaults', async () => {
    const view = await prefs.get()
    expect(view.saveLocation).toEqual({ path: join(dir, 'personal', 'Owner 事务'), custom: false })
    expect(view.sources).toEqual({ github: true, docs: true, thirdParty: false })
    expect(await prefs.affairParent()).toEqual({
      path: join(dir, 'personal', 'Owner 事务'),
      custom: false,
    })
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

  it('uses a registered output directory and refuses to fall back when it disappears', async () => {
    picked = join(dir, 'research-out')
    const view = (await prefs.register('output'))!
    expect(view.saveLocation).toEqual({ path: picked, custom: true })
    expect(await prefs.affairParent()).toEqual({ path: picked, custom: true })
    await rename(picked, picked + '-moved')
    await expect(prefs.affairParent()).rejects.toThrow(/默认保存位置不可用/)
    expect((await prefs.get()).saveLocation.error).toMatch(/不存在/)
    const reset = await prefs.setDefaultParent(null)
    expect(reset.saveLocation.custom).toBe(false)
  })

  it('registers reference directories without granting them, and counts grants', async () => {
    picked = join(dir, 'notes')
    const view = (await prefs.register('reference'))!
    expect(view.roots).toMatchObject([{ purpose: 'reference', label: 'notes', grantedAffairs: 2 }])
    expect(view.defaultParentId).toBeNull()
    expect((await prefs.reference(view.roots[0].id)).path).toBe(picked)
    await expect(prefs.setDefaultParent(view.roots[0].id)).rejects.toThrow(/登记保存位置/)
    expect((await prefs.remove(view.roots[0].id)).roots).toEqual([])
  })

  it('returns null when the picker is cancelled and stores source preferences', async () => {
    picked = undefined
    expect(await prefs.register('reference')).toBeNull()
    const view = await prefs.update({ sources: { github: true, docs: false, thirdParty: true } })
    expect(view.sources).toEqual({ github: true, docs: false, thirdParty: true })
  })
})
