import { create } from 'zustand'

// A full-window view can host the existing status control. The recorder, settings,
// pending commands and result panel stay mounted in the status bar.
type RecordingSlot = { element: HTMLElement; revealWorkbench: () => void }
export const useRecordingSlot = create<{ slot: RecordingSlot | null }>(() => ({ slot: null }))

export function hostRecordingControl(element: HTMLElement, revealWorkbench: () => void) {
  const slot = { element, revealWorkbench }
  useRecordingSlot.setState({ slot })
  return () => {
    if (useRecordingSlot.getState().slot === slot) useRecordingSlot.setState({ slot: null })
  }
}
