import { describe, expect, it, vi } from 'vitest'
import {
  parseAgyModelsOutput,
  parseClaudeModelsResult,
  parseCodexModelsResult,
  RuntimeModelCatalogService,
} from './runtime-model-catalog'

describe('runtime-model-catalog parsers', () => {
  it('parses agy models output with spinner frames and groups by quota pool', () => {
    const raw = [
      '\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high            Gemini Neon (High)',
      'gemini-4-carbon-high          Gemini Carbon (High)',
      'claude-opus-5-5-high          Claude Opus 5.5 (High)',
      'gemini-4-neon-high            Gemini Neon (High)',
    ].join('\n')

    expect(parseAgyModelsOutput(raw)).toEqual([
      {
        id: 'gemini-4-neon-high',
        displayName: 'Gemini Neon (High)',
        group: 'Gemini 系列',
        pool: 'gemini',
      },
      {
        id: 'gemini-4-carbon-high',
        displayName: 'Gemini Carbon (High)',
        group: 'Gemini 系列',
        pool: 'gemini',
      },
      {
        id: 'claude-opus-5-5-high',
        displayName: 'Claude Opus 5.5 (High)',
        group: 'Claude / GPT 系列',
        pool: 'claude-gpt',
      },
    ])
  })

  it('parses Codex model/list response, skipping hidden models and recording default', () => {
    const parsed = parseCodexModelsResult({
      data: [
        { id: 'hidden-model', displayName: 'Hidden', hidden: true },
        { model: 'gpt-5.4', displayName: 'GPT-5.4', description: 'Primary', isDefault: true },
        { id: 'gpt-5.4-mini', displayName: 'GPT-5.4 Mini' },
      ],
    })
    expect(parsed.defaultModelId).toBe('gpt-5.4')
    expect(parsed.models).toEqual([
      {
        id: 'gpt-5.4',
        displayName: 'GPT-5.4',
        description: 'Primary',
        group: 'Codex 可用模型',
        isDefault: true,
      },
      {
        id: 'gpt-5.4-mini',
        displayName: 'GPT-5.4 Mini',
        description: undefined,
        group: 'Codex 可用模型',
      },
    ])
  })

  it('parses Claude supportedModels entries', () => {
    expect(
      parseClaudeModelsResult([
        { value: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6', description: 'Balanced' },
        { value: 'invalid model id', displayName: 'Invalid' },
      ]),
    ).toEqual([
      {
        id: 'claude-sonnet-4-6',
        displayName: 'Claude Sonnet 4.6',
        description: 'Balanced',
        group: 'Claude 可用模型',
      },
    ])
  })
})

describe('RuntimeModelCatalogService', () => {
  it('caches ready catalogs until TTL expires or force refresh is requested', async () => {
    let clock = 1_000
    const probeAgy = vi.fn(async () => ({
      runtimeKey: 'agy' as const,
      status: 'ready' as const,
      models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' }],
      fetchedAt: clock,
    }))
    const service = new RuntimeModelCatalogService({ probeAgy, now: () => clock })

    const first = await service.listModels('agy')
    const second = await service.listModels('agy')
    expect(first).toBe(second)
    expect(probeAgy).toHaveBeenCalledTimes(1)

    await service.listModels('agy', { force: true })
    expect(probeAgy).toHaveBeenCalledTimes(2)

    clock += 6 * 60_000
    await service.listModels('agy')
    expect(probeAgy).toHaveBeenCalledTimes(3)
  })

  it('does not cache failed probes so retries immediately re-probe', async () => {
    const probeCodex = vi
      .fn()
      .mockResolvedValueOnce({
        runtimeKey: 'codex' as const,
        status: 'failed' as const,
        models: [],
        error: 'timeout',
        fetchedAt: 100,
      })
      .mockResolvedValueOnce({
        runtimeKey: 'codex' as const,
        status: 'ready' as const,
        models: [{ id: 'gpt-5.4', displayName: 'gpt-5.4' }],
        fetchedAt: 200,
      })
    const service = new RuntimeModelCatalogService({ probeCodex, now: () => 200 })

    expect((await service.listModels('codex')).status).toBe('failed')
    expect((await service.listModels('codex')).status).toBe('ready')
    expect(probeCodex).toHaveBeenCalledTimes(2)
  })
})
