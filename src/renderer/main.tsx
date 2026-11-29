// ShotCrew 2026: expose model readiness for browser acceptance. See MODIFICATIONS.md.
import { getSceneManager } from './export/scene-access'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { useStore } from './store'
import {
  exportShot,
  exportStillAtPlayhead,
  exportDims,
  renderStillPngForTest,
  renderRawForTest,
  type ExportResolution
} from './export/exporter'
import { registerControlHandler } from './control/handler'
import { getProfile } from '@engine/profiles'
import { MOTION_PRESETS } from '@engine/motions'
import { ACTION_PRESETS } from '@engine/action-presets'
import type { AspectId } from '@engine/types'

// Automation surface for the e2e smoke test and for AI-agent driving —
// not a public API; see AGENTS.md.
;(window as unknown as Record<string, unknown>).__blockout = {
  wallWarning: (time?: number) => getSceneManager()?.wallWarning(time),
  store: useStore,
  getModelStatus: () => getSceneManager()?.getModelStatus() ?? null,
  interiorLightForTest: () => getSceneManager()?.interiorLightStateForTest() ?? null,
  waitForModels: async () => {
    const manager = getSceneManager()
    if (!manager) throw Error('The shot viewport is unavailable')
    return manager.waitForModels()
  },
  exportShot,
  exportStillAtPlayhead,
  exportDimsForTest: (profileId: string, aspect: AspectId, res: ExportResolution) =>
    exportDims(getProfile(profileId), aspect, res),
  renderStillPngForTest,
  renderRawForTest,
  MOTION_PRESETS,
  ACTION_PRESETS
}

// External agents (MCP clients) drive the app through this whitelist.
registerControlHandler()

const root = createRoot(document.getElementById('root')!)
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
