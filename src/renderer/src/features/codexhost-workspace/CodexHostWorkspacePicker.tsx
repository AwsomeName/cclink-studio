import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useAppPageStore } from '../../stores/app-page-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import {
  beginWorkspaceRuntimeTransition,
  cancelWorkspaceRuntimeTransition,
  isWorkspaceRuntimeTransitionCurrent,
} from '../../utils/workspace-transition'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { CodexHostMachineStep } from './CodexHostMachineStep'
import { CodexHostOpeningView } from './CodexHostOpeningOverlay'
import { CodexHostProjectStep } from './CodexHostProjectStep'
import {
  basenameOf,
  buildInlineOpenError,
  cleanMachineDisplayName,
  expandHomePath,
  shortenHomePath,
  type InlineOpenError,
  type MachineProbeState,
  type PendingOpenState,
} from './codexhost-workspace-picker-model'
import { useCodexHostMachineProbes } from './use-codexhost-machine-probes'

export { cleanMachineDisplayName, expandHomePath, shortenHomePath }

const OPENING_OVERLAY_DELAY_MS = 150
const OPENING_SLOW_HINT_DELAY_MS = 3_000

export interface CodexHostWorkspacePickerProps {
  onOpened: () => void
  onBack?: () => void
  initialMachineId?: string | null
}

export function CodexHostWorkspacePicker({
  onOpened,
  onBack,
  initialMachineId,
}: CodexHostWorkspacePickerProps): React.ReactElement {
  const {
    machines,
    listError,
    selectedMachineId,
    setSelectedMachineId,
    probes,
    probeMachine,
    nowSec,
  } = useCodexHostMachineProbes(initialMachineId)

  const [searchQuery, setSearchQuery] = useState('')
  const [pendingOpen, setPendingOpen] = useState<PendingOpenState | null>(null)
  const [openError, setOpenError] = useState<InlineOpenError | null>(null)

  const openRemoteRefs = useOpenProjectsStore((state) => state.openRemoteWorkspaceRefs)
  const recentRefs = useOpenProjectsStore((state) => state.recentWorkspaceRefs)

  const mountedRef = useRef(true)
  const openAttemptIdRef = useRef(0)
  const pendingOpenRef = useRef<PendingOpenState | null>(null)
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearOpenTimers = useCallback(() => {
    if (overlayTimerRef.current) {
      clearTimeout(overlayTimerRef.current)
      overlayTimerRef.current = null
    }
    if (slowTimerRef.current) {
      clearTimeout(slowTimerRef.current)
      slowTimerRef.current = null
    }
  }, [])

  const cancelPendingOpen = useCallback(() => {
    clearOpenTimers()
    openAttemptIdRef.current += 1
    const active = pendingOpenRef.current
    if (active) {
      cancelWorkspaceRuntimeTransition(active.generation)
      pendingOpenRef.current = null
    }
    setPendingOpen(null)
  }, [clearOpenTimers])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearOpenTimers()
      openAttemptIdRef.current += 1
      const active = pendingOpenRef.current
      if (active) {
        cancelWorkspaceRuntimeTransition(active.generation)
        pendingOpenRef.current = null
      }
    }
  }, [clearOpenTimers])

  useEscapeDismiss(!!pendingOpen, cancelPendingOpen)

  const handleClose = useCallback(() => {
    cancelPendingOpen()
    onOpened()
  }, [cancelPendingOpen, onOpened])

  const goToRemoteDevices = useCallback(
    (machineId?: string) => {
      cancelPendingOpen()
      onOpened()
      const target = machineId ?? selectedMachineId
      useAppPageStore.getState().openSettings(target ? 'codexhost:' + target : 'codexhost')
    },
    [cancelPendingOpen, onOpened, selectedMachineId],
  )

  const selectMachine = useCallback(
    (machineId: string) => {
      setSelectedMachineId(machineId)
      setSearchQuery('')
      setOpenError(null)
    },
    [setSelectedMachineId],
  )

  const selectedMachine = useMemo(
    () => machines?.find((item) => item.id === selectedMachineId) ?? null,
    [machines, selectedMachineId],
  )

  const selectedProbe: MachineProbeState = selectedMachine
    ? (probes[selectedMachine.id] ?? { kind: 'probing' })
    : { kind: 'probing' }
  const projects = selectedProbe.kind === 'online' ? selectedProbe.data : null

  const startOpen = useCallback(
    async (rawInput: string, explicitName?: string): Promise<void> => {
      if (!selectedMachine || pendingOpenRef.current) return
      const cleanName = cleanMachineDisplayName(projects?.machineName ?? selectedMachine.name)
      const trimmedRaw = rawInput.trim()
      const isPosixOrTilde =
        trimmedRaw.startsWith('/') || trimmedRaw === '~' || trimmedRaw.startsWith('~/')
      if (!isPosixOrTilde) {
        setOpenError({
          code: 'INVALID_PATH',
          title: '请输入完整的文件夹路径',
          body: '路径需以 / 或 ~/ 开头，例如 ~/work/my-app（目前仅支持 macOS 与 Linux 电脑）。',
          detail: '校验规则：POSIX 绝对路径',
        })
        return
      }

      const candidatePath = expandHomePath(trimmedRaw, projects?.homeDir)
      const attemptId = openAttemptIdRef.current + 1
      openAttemptIdRef.current = attemptId
      const generation = beginWorkspaceRuntimeTransition()

      const nextPending: PendingOpenState = {
        attemptId,
        generation,
        name: explicitName || basenameOf(candidatePath),
        path: candidatePath,
        showOverlay: false,
        slow: false,
      }
      pendingOpenRef.current = nextPending
      setPendingOpen(nextPending)
      setOpenError(null)

      clearOpenTimers()
      overlayTimerRef.current = setTimeout(() => {
        if (!mountedRef.current || pendingOpenRef.current?.attemptId !== attemptId) return
        setPendingOpen((prev) =>
          prev && prev.attemptId === attemptId ? { ...prev, showOverlay: true } : prev,
        )
      }, OPENING_OVERLAY_DELAY_MS)
      slowTimerRef.current = setTimeout(() => {
        if (!mountedRef.current || pendingOpenRef.current?.attemptId !== attemptId) return
        setPendingOpen((prev) =>
          prev && prev.attemptId === attemptId ? { ...prev, slow: true } : prev,
        )
      }, OPENING_SLOW_HINT_DELAY_MS)

      const failAttempt = (error: InlineOpenError) => {
        clearOpenTimers()
        cancelWorkspaceRuntimeTransition(generation)
        pendingOpenRef.current = null
        setPendingOpen(null)
        setOpenError(error)
      }

      try {
        const prepared = await window.cclinkStudio.codexHostWorkspace.prepareOpen({
          machineId: selectedMachine.id,
          path: candidatePath,
        })
        if (!mountedRef.current || openAttemptIdRef.current !== attemptId) return
        if (!isWorkspaceRuntimeTransitionCurrent(generation)) {
          cancelPendingOpen()
          return
        }

        if (!prepared.success) {
          failAttempt({
            code: 'OPEN_FAILED',
            title: '无法打开这个文件夹',
            body: prepared.error.message,
            detail: `错误码：${prepared.error.code}`,
            retryPath: candidatePath,
            retryName: explicitName,
          })
          return
        }

        if (!prepared.value.ok) {
          failAttempt(buildInlineOpenError(prepared.value, candidatePath, cleanName, explicitName))
          return
        }

        const resolvedPath = prepared.value.path
        const ref = remoteWorkspaceRef(
          {
            endpointId: selectedMachine.id,
            workspaceId: resolvedPath,
            path: resolvedPath,
            label: explicitName || basenameOf(resolvedPath),
            endpointName: cleanMachineDisplayName(
              prepared.value.machineName || projects?.machineName || selectedMachine.name,
            ),
          },
          'codexhost',
        )
        await openWorkspaceRef(ref, { generation })
        if (!mountedRef.current || openAttemptIdRef.current !== attemptId) return
        clearOpenTimers()
        pendingOpenRef.current = null
        setPendingOpen(null)
        onOpened()
      } catch (reason) {
        if (!mountedRef.current || openAttemptIdRef.current !== attemptId) return
        failAttempt({
          code: 'OPEN_FAILED',
          title: '打开远程工作空间失败',
          body: reason instanceof Error ? reason.message : String(reason),
          detail: '切换工作空间未完成',
          retryPath: candidatePath,
          retryName: explicitName,
        })
      }
    },
    [
      cancelPendingOpen,
      clearOpenTimers,
      onOpened,
      projects?.homeDir,
      projects?.machineName,
      selectedMachine,
    ],
  )

  const openKeys = useMemo(
    () => new Set(openRemoteRefs.map((ref) => workspaceRefKey(ref))),
    [openRemoteRefs],
  )

  if (!machines || !selectedMachine) {
    return (
      <CodexHostMachineStep
        machines={machines}
        listError={listError}
        probes={probes}
        openRemoteRefs={openRemoteRefs}
        nowSec={nowSec}
        onBack={onBack}
        onClose={handleClose}
        onSelectMachine={selectMachine}
        onRetryMachine={probeMachine}
        onOpenRemoteDevices={goToRemoteDevices}
      />
    )
  }

  const cleanMachineName = cleanMachineDisplayName(projects?.machineName ?? selectedMachine.name)

  return (
    <>
      {pendingOpen?.showOverlay && (
        <CodexHostOpeningView
          cleanMachineName={cleanMachineName}
          homeDir={projects?.homeDir}
          pendingOpen={pendingOpen}
          onCancel={cancelPendingOpen}
          onClose={handleClose}
        />
      )}
      <div hidden={pendingOpen?.showOverlay} className="chs-project-container">
        <CodexHostProjectStep
          machine={selectedMachine}
          cleanMachineName={cleanMachineName}
          isSingleMachine={machines.length === 1}
          probe={selectedProbe}
          nowSec={nowSec}
          busy={pendingOpen !== null}
          searchQuery={searchQuery}
          openError={openError}
          openKeys={openKeys}
          recentRefs={recentRefs}
          onSearchChange={(value) => {
            setSearchQuery(value)
            if (openError) setOpenError(null)
          }}
          onStartOpen={(path, name) => void startOpen(path, name)}
          onRefresh={() => probeMachine(selectedMachine.id)}
          onBack={onBack}
          onSwitchMachine={() => {
            setSelectedMachineId(null)
            setOpenError(null)
          }}
          onOpenRemoteDevices={() => goToRemoteDevices()}
          onClose={handleClose}
        />
      </div>
    </>
  )
}
