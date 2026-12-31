import { create } from 'zustand'
export const useAffairPanel = create<{ slot: HTMLDivElement | null }>(() => ({ slot: null }))
export const attachAffairPanel = (slot: HTMLDivElement | null) => useAffairPanel.setState({ slot })
