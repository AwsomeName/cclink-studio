import { createRoot } from 'react-dom/client'
import type { VoiceBarApi } from '@shared/voice-bar'
import { VoiceBar } from './VoiceBar'
import workbenchCss from '../assets/main.css?inline'
import './voice-bar.css'

declare global {
  interface Window {
    voiceBar: VoiceBarApi
  }
}
// Keep main.css in the workbench's original cascade. Adopt only its theme declarations.
function installThemeVariables() {
  const source = new CSSStyleSheet()
  source.replaceSync(workbenchCss)
  const theme = new CSSStyleSheet()
  for (const rule of source.cssRules) {
    if (!(rule instanceof CSSStyleRule)) continue
    if (rule.selectorText !== ':root' && rule.selectorText !== '[data-theme="light"]') continue
    const variables = Array.from(rule.style)
      .filter((name) => name.startsWith('--'))
      .map((name) => name + ':' + rule.style.getPropertyValue(name))
      .join(';')
    theme.insertRule(rule.selectorText + '{' + variables + '}', theme.cssRules.length)
  }
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, theme]
}
installThemeVariables()
const api = window.voiceBar
const root = createRoot(document.getElementById('root')!)
let revision = -1
async function refresh() {
  const state = await api.getSnapshot().catch(() => null)
  if (!state || state.revision <= revision) return
  revision = state.revision
  document.documentElement.dataset.theme = state.theme
  root.render(<VoiceBar state={state} command={api.command} />)
}
const dispose = api.onChanged(refresh)
window.addEventListener('pagehide', dispose, { once: true })
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    void api.command({ type: 'return-focus' })
  }
})
void refresh()
