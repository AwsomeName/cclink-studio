import { useLayoutEffect, useMemo, useRef } from 'react'
import { workspaceRefLabel, type ProjectRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useBoundProjectId, useBoundTabAgent } from '../agent-conversations/use-bound-tab-agent'
import type { Binding } from '../agent-conversations/bound-tab-context'
import { promotionPage, type PromotionStage } from './promotion-stages'

export function usePromotionAgent(
  ref: ProjectRef,
  tabId: string,
  stage: PromotionStage,
  read?: () => Record<string, string> | undefined,
  contextHeader?: Binding['contextHeader'],
) {
  const name = useWorkspaceStore((s) =>
    ref.kind === 'local' && s.settingsSnapshot?.workspacePath === ref.path
      ? s.settingsSnapshot.settings.name
      : undefined,
  )
  const identity = useBoundProjectId(ref, ref.kind === 'local' ? stage : undefined)
  // Read the latest committed view when sending, without rebinding on filter changes.
  const latest = useRef(read)
  useLayoutEffect(() => {
    latest.current = read
  }, [read])
  const promotion = useMemo(() => ({ stage, read: () => latest.current?.() }), [stage])
  useBoundTabAgent({
    ref,
    tabId,
    ...(ref.kind === 'local' ? identity : {}),
    title: promotionPage(stage)!.name + ' · ' + (name || workspaceRefLabel(ref)),
    promotion,
    contextHeader,
  })
}
