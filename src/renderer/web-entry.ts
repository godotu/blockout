// ShotCrew local-browser adaptation, 2026. See NOTICE and MODIFICATIONS.md.
import type { BlockoutAPI } from '../preload/index'
declare global {
  interface Window {
    blockoutProjectFolder?: string
    createShotcrewBlockoutBridge?: (client: Window) => { api: BlockoutAPI; folder: string }
  }
}
async function launch() {
  let hosted
  if (window.blockout && window.blockoutProjectFolder) {
    hosted = { api: window.blockout, folder: window.blockoutProjectFolder }
  } else if (window.parent !== window) {
    // The browser enforces same-origin access to the parent factory.
    hosted = window.parent.createShotcrewBlockoutBridge?.(window)
    if (!hosted) throw new Error('The host did not supply the ShotCrew editor bridge.')
  }
  const { api, folder } = hosted ?? (await (await import('./web-local')).localBridge())
  window.blockout = api
  const { useStore } = await import('./store')
  const stored = await api.loadProject(folder)
  const first = stored.backupNewer ? stored.backupJson : stored.json
  const fallback = stored.backupNewer ? stored.json : stored.backupJson
  if (first || fallback) {
    const store = useStore.getState()
    const ok =
      (first && store.loadFromJson(folder, first)) || (fallback && store.loadFromJson(folder, fallback))
    if (!ok) console.error('Could not open the selected Blockout project.')
    else if (stored.backupNewer) store.toast('Recovered the newer autosave. Save to keep it.', 'success')
  }
  await import('./main')
}
void launch().catch((error) => {
  document.getElementById('root')!.textContent = 'Could not start Blockout: ' + String(error)
})
