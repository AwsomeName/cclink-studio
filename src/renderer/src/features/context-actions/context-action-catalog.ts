import { desktopCommands, desktopContributions } from './domains/desktop-context-actions'
import { frontendCommands, frontendContributions } from './domains/frontend-context-actions'
import {
  appDevelopmentCommands,
  appDevelopmentContributions,
} from './domains/app-development-context-actions'
import {
  messageImageCommands,
  messageImageContributions,
} from './domains/message-image-context-actions'
import {
  createTabConversationCommands,
  tabConversationContributions,
} from './domains/tab-conversation-actions'
import { createTabContextCommands, tabMenuContributions } from './domains/tab-context-actions'
import {
  createEditorGroupCommands,
  editorGroupMenuContributions,
} from '../editor-groups/editor-group-commands'
import { createVoiceBarCommands, voiceBarContributions } from '../voice-bar/voice-bar-commands'
import { createTtsCommands, ttsMenuContributions } from '../local-tts/tts-commands'
import { createFileContextCommands, fileMenuContributions } from './domains/file-context-actions'
import {
  createLocalEntryContextCommands,
  localEntryMenuContributions,
} from './domains/local-entry-context-actions'
import {
  createProjectContextCommands,
  projectMenuContributions,
} from './domains/project-context-actions'
import {
  createSelectionContextCommands,
  selectionMenuContributions,
} from './domains/selection-context-actions'
import {
  createThreadContextCommands,
  threadMenuContributions,
} from './domains/thread-context-actions'
import {
  createRemoteThreadContextCommands,
  remoteThreadMenuContributions,
} from './domains/remote-thread-context-actions'
import {
  codexHostThreadMenuContributions,
  createCodexHostThreadContextCommands,
} from './domains/codexhost-thread-context-actions'
import { createShellContextCommands, shellMenuContributions } from './domains/shell-context-actions'
import {
  createEditorContextCommands,
  editorMenuContributions,
} from './domains/editor-context-actions'
import {
  createTerminalContextCommands,
  terminalMenuContributions,
} from './domains/terminal-context-actions'
import {
  createMessageContextCommands,
  messageMenuContributions,
} from './domains/message-context-actions'
import {
  createDataSourceContextCommands,
  dataSourceMenuContributions,
} from './domains/data-source-context-actions'
import {
  createProductionContextCommands,
  productionMenuContributions,
} from './domains/production-context-actions'
import {
  androidMenuContributions,
  createAndroidContextCommands,
} from './domains/android-context-actions'
import {
  createSettingsContextCommands,
  settingsMenuContributions,
} from './domains/settings-context-actions'
import {
  createImagePreviewContextCommands,
  imagePreviewMenuContributions,
} from './domains/image-preview-context-actions'
import {
  createAltiumContextCommands,
  altiumMenuContributions,
} from './domains/altium-context-actions'

export const contextActionCommands = [
  ...desktopCommands,
  ...createVoiceBarCommands(),
  ...createTtsCommands(),
  ...createTabContextCommands(),
  ...createTabConversationCommands(),
  ...createEditorGroupCommands(),
  ...createFileContextCommands(),
  ...createLocalEntryContextCommands(),
  ...createProjectContextCommands(),
  ...createSelectionContextCommands(),
  ...createThreadContextCommands(),
  ...createRemoteThreadContextCommands(),
  ...createCodexHostThreadContextCommands(),
  ...createShellContextCommands(),
  ...createEditorContextCommands(),
  ...createTerminalContextCommands(),
  ...createMessageContextCommands(),
  ...createDataSourceContextCommands(),
  ...createProductionContextCommands(),
  ...createAndroidContextCommands(),
  ...createSettingsContextCommands(),
  ...messageImageCommands,
  ...createImagePreviewContextCommands(),
  ...createAltiumContextCommands(),
  ...frontendCommands,
  ...appDevelopmentCommands,
]

export const contextActionContributions = [
  ...desktopContributions,
  ...voiceBarContributions,
  ...ttsMenuContributions,
  ...tabMenuContributions,
  ...tabConversationContributions,
  ...editorGroupMenuContributions,
  ...fileMenuContributions,
  ...localEntryMenuContributions,
  ...projectMenuContributions,
  ...selectionMenuContributions,
  ...threadMenuContributions,
  ...remoteThreadMenuContributions,
  ...codexHostThreadMenuContributions,
  ...shellMenuContributions,
  ...editorMenuContributions,
  ...terminalMenuContributions,
  ...messageMenuContributions,
  ...dataSourceMenuContributions,
  ...productionMenuContributions,
  ...androidMenuContributions,
  ...settingsMenuContributions,
  ...messageImageContributions,
  ...imagePreviewMenuContributions,
  ...altiumMenuContributions,
  ...frontendContributions,
  ...appDevelopmentContributions,
]

export const contextActionExternalCommandIds = new Set([
  'desktop.newTab',
  'desktop.connectOther',
  'workbench.moveTabToNewWindow',
  'workbench.closeTab',
  'workbench.saveAs',
  'workbench.reopenClosedTab',
  'workbench.find',
  'workbench.toggleSidebar',
  'diagnostics.copyWorkspaceState',
])
