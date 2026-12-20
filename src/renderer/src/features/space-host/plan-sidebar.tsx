import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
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
