import React from 'react'
import { createRoot } from 'react-dom/client'
import { ActivityBar } from '../../src/renderer/src/components/activity-bar/ActivityBar'
import '../../src/renderer/src/assets/main.css'

import { useWorkspaceStore } from '../../src/renderer/src/stores/workspace-store'
const path = new URLSearchParams(location.search).get('workspace')
if (path) useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path } })
createRoot(document.getElementById('root')!).render(
  <div style={{ width: 250, height: '100vh' }}>
    <ActivityBar />
  </div>,
)
