import { createContext, useContext, type ReactNode } from 'react'
import { FoldedTabCreateActions as TabActions } from '../../components/workbench/TabBar'

// Only Studio can mount the bounded guest slot in the reviewed toolbar.
// The project component itself runs in the guest and never crosses this context.
export const SpaceActionSlot = createContext<ReactNode>(null)

export function FoldedTabCreateActions() {
  const slot = useContext(SpaceActionSlot)
  return (
    <>
      {slot}
      <TabActions />
    </>
  )
}
