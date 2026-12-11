import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import { classifyProbeFailure, type MachineProbeState } from './codexhost-workspace-picker-model'

export function useCodexHostMachineProbes(initialMachineId?: string | null) {
  const [machines, setMachines] = useState<CodexHostMachine[] | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [selectedMachineId, setSelectedMachineId] = useState<string | null>(null)
  const [probes, setProbes] = useState<Record<string, MachineProbeState>>({})
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000))

  const mountedRef = useRef(true)
  const probeSeqRef = useRef<Record<string, number>>({})

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const hasRateLimited = useMemo(
    () =>
      Object.values(probes).some(
        (probe) =>
          probe.kind === 'error' &&
          probe.category === 'rate-limited' &&
          probe.retryAfterUntil !== undefined &&
          probe.retryAfterUntil > nowSec,
      ),
    [nowSec, probes],
  )

  useEffect(() => {
    if (!hasRateLimited) return
    const timer = setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000))
    }, 1000)
    return () => clearInterval(timer)
  }, [hasRateLimited])

  const probeMachine = useCallback((machineId: string) => {
    const seq = (probeSeqRef.current[machineId] ?? 0) + 1
    probeSeqRef.current[machineId] = seq
    setProbes((prev) => ({ ...prev, [machineId]: { kind: 'probing' } }))

    void window.cclinkStudio.codexHostWorkspace
      .listProjects({ machineId })
      .then((result) => {
        if (!mountedRef.current || probeSeqRef.current[machineId] !== seq) return
        if (result.success) {
          setProbes((prev) => ({
            ...prev,
            [machineId]: { kind: 'online', data: result.value },
          }))
          return
        }
        const category = classifyProbeFailure(result.error)
        const retryAfterUntil =
          category === 'rate-limited'
            ? Math.floor(Date.now() / 1000) + (result.error.retryAfterSec ?? 60)
            : undefined
        setProbes((prev) => ({
          ...prev,
          [machineId]: {
            kind: 'error',
            category,
            code: result.error.code,
            ...(result.error.networkCode ? { networkCode: result.error.networkCode } : {}),
            ...(retryAfterUntil !== undefined ? { retryAfterUntil } : {}),
          },
        }))
      })
      .catch(() => {
        if (!mountedRef.current || probeSeqRef.current[machineId] !== seq) return
        setProbes((prev) => ({
          ...prev,
          [machineId]: { kind: 'error', category: 'offline', code: 'unreachable' },
        }))
      })
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.cclinkStudio.codexHostWorkspace
      .listMachines()
      .then((result) => {
        if (cancelled || !mountedRef.current) return
        if (!result.success) {
          setMachines([])
          setListError(result.error.message)
          return
        }
        const list = result.value
        setMachines(list)
        const initialProbes: Record<string, MachineProbeState> = {}
        for (const item of list) initialProbes[item.id] = { kind: 'probing' }
        setProbes(initialProbes)

        const matched = initialMachineId
          ? list.find((item) => item.id === initialMachineId)
          : undefined
        if (matched) setSelectedMachineId(matched.id)
        else if (list.length === 1) setSelectedMachineId(list[0]!.id)

        for (const item of list) probeMachine(item.id)
      })
      .catch(() => {
        if (!cancelled && mountedRef.current) {
          setMachines([])
          setListError('无法读取已配对电脑列表')
        }
      })
    return () => {
      cancelled = true
    }
  }, [initialMachineId, probeMachine])

  return {
    machines,
    listError,
    selectedMachineId,
    setSelectedMachineId,
    probes,
    probeMachine,
    nowSec,
  }
}
