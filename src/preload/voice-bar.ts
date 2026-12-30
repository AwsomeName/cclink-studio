import { contextBridge } from 'electron'
import { voiceBarApi } from './voice-bar-api'
contextBridge.exposeInMainWorld('voiceBar', voiceBarApi)
