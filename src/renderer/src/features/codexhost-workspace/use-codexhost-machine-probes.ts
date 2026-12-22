import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useCodexHostSessionStore } from './codexhost-session-store'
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

  const links = useCodexHostSessionStore((s) => s.links)
  const retries = useCodexHostSessionStore((s) => s.retries)
  const localOffline = useCodexHostSessionStore((s) => s.localOffline)
  const refs = useOpenProjectsStore((s) => s.openRemoteWorkspaceRefs)
  const probeMachine = useCallback((machineId: string, manual = true) => {
    const seq = (probeSeqRef.current[machineId] ?? 0) + 1
    probeSeqRef.current[machineId] = seq
    const live = useCodexHostSessionStore.getState()
    const link = live.links[machineId]
    if (
      link &&
      link !== 'idle' &&
      link !== 'online' &&
      useOpenProjectsStore
        .getState()
        .openRemoteWorkspaceRefs.some(
          (ref) => ref.transport === 'codexhost' && ref.endpointId === machineId,
        )
    ) {
      if (
        manual &&
        (link === 'offline' || link === 'reconnecting') &&
        !live.localOffline[machineId] &&
        !live.retries[machineId]?.limited
      )
        void window.cclinkStudio.computeSlots.refresh({ nodeId: 'codexhost:' + machineId })
      return
    }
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

        for (const item of list) probeMachine(item.id, false)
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

  const previousLinks = useRef(links)
  useEffect(() => {
    const previous = previousLinks.current
    previousLinks.current = links
    for (const { id } of machines ?? []) {
      if (
        links[id] === 'online' &&
        previous[id] &&
        previous[id] !== 'online' &&
        (previous[id] !== 'checking' || probes[id]?.kind === 'probing') &&
        refs.some((ref) => ref.transport === 'codexhost' && ref.endpointId === id)
      )
        probeMachine(id, false)
    }
  }, [links, machines, probeMachine, refs, probes])
  const current = { ...probes }
  for (const ref of refs) {
    if (ref.transport !== 'codexhost') continue
    const id = ref.endpointId
    const link = links[id]
    if (!link || link === 'idle' || link === 'online') continue
    const retry = retries[id]
    if (link === 'connecting' || link === 'checking') current[id] = { kind: 'probing' }
    else
      current[id] = {
        kind: 'error',
        code: link,
        category:
          link === 'auth-failed'
            ? 'auth'
            : link === 'identity-mismatch' || link === 'incompatible'
              ? 'incompatible'
              : retry?.limited
                ? 'rate-limited'
                : 'offline',
        retryAfterUntil: retry?.limited ? Math.ceil(retry.at / 1000) : undefined,
        recovery: localOffline[id]
          ? '本机断网，联网后自动恢复'
          : link === 'identity-mismatch'
            ? '主机身份不符，已停止重连'
            : retry
              ? '下次检查 ' + new Date(retry.at).toLocaleTimeString()
              : undefined,
      }
  }

  return {
    machines,
    listError,
    selectedMachineId,
    setSelectedMachineId,
    probes: current,
    probeMachine,
    nowSec,
  }
}
