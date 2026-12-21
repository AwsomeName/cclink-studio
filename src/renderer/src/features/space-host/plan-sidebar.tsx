import {
  createContext,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

// Only the reviewed renderer can mount a portal. Guest code has its own local layout.
type Target = { workspace: string; node: HTMLDivElement }
const PlanTarget = createContext<Target | null>(null)
const RegisterTarget = createContext<(target: Target | null) => void>(() => {})

export function PlanSidebarProvider({ children }: { children: ReactNode }) {
  const [target, register] = useState<Target | null>(null)
  return (
    <RegisterTarget.Provider value={register}>
      <PlanTarget.Provider value={target}>{children}</PlanTarget.Provider>
    </RegisterTarget.Provider>
  )
}

export function usePlanSidebarTarget() {
  return useContext(PlanTarget)
}

// An isolated plan page keeps its navigation inside the guest and leaves the slot empty.
export function useHasPlanSidebar(workspace: string | undefined) {
  const target = usePlanSidebarTarget()
  const slot = target && target.workspace === workspace ? target.node : null
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!slot) return () => {}
      const observer = new MutationObserver(notify)
      observer.observe(slot, { childList: true })
      return () => observer.disconnect()
    },
    [slot],
  )
  return useSyncExternalStore(
    subscribe,
    () => Boolean(slot?.childElementCount),
    () => false,
  )
}

export function PlanSidebarSlot({ workspace }: { workspace: string }) {
  const register = useContext(RegisterTarget)
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      register(node ? { workspace, node } : null)
    },
    [register, workspace],
  )
  return <div className="activity-plan-slot" ref={attach} />
}

export function DiaryPlanSidebar({
  workspace,
  children,
}: {
  workspace: string
  children: ReactNode
}) {
  const target = usePlanSidebarTarget()
  return target?.workspace === workspace ? createPortal(children, target.node) : null
}
