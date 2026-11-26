// ShotCrew local-browser adaptation, 2026. See NOTICE and MODIFICATIONS.md.
import type { BlockoutAPI } from '../preload/index'
import type { PlatformInfo } from '../preload/index'

const headers = { 'X-Blockout-Local': '1' }
async function request(route: string, body?: BodyInit) {
  const res = await fetch('/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body,
    cache: 'no-store'
  })
  if (!res.ok) throw new Error(await res.text())
  return res
}
async function json<T>(route: string, body?: BodyInit): Promise<T> {
  return (await request(route, body)).json()
}
const encode = encodeURIComponent
export async function localBridge() {
  const info = await json<{ folder: string; name: string; platform: PlatformInfo; version: string }>('info')
  const folder = info.folder
  const uploads = new Map<string, File>()
  const listeners = new Set<(id: string, code: number, log: string) => void>()
  async function upload(kind: string, key: string) {
    const file = uploads.get(key)
    if (!file) throw new Error('Select a file first.')
    try {
      return await json<{ relativePath: string; name: string }>(
        'import?kind=' + kind + '&name=' + encode(file.name),
        file
      )
    } finally {
      uploads.delete(key)
    }
  }
  let revision = 'empty'
  let pending: Promise<unknown> = Promise.resolve()
  async function save(which: string, contents: string) {
    try {
      const commit = pending.then(async () => {
        const result = await json<{ revision: string }>(which + '?revision=' + encode(revision), contents)
        revision = result.revision
      })
      pending = commit.catch(() => {})
      await commit
      return true
    } catch (e) {
      window.alert(String(e))
      throw e
    }
  }
  const api: BlockoutAPI = {
    platform: info.platform,
    newProjectDialog: async () => {
      const current = await api.loadProject(folder)
      if (current.json || current.backupJson) {
        window.alert(
          'This server is bound to an existing project. Start another server with a new .blockout folder.'
        )
        return null
      }
      return { folder, name: info.name }
    },
    openProjectDialog: async () => folder,
    saveProject: (_, contents) => save('project', contents),
    saveBackup: (_, contents) => save('backup', contents),
    loadProject: async () => {
      const result = await json<Awaited<ReturnType<BlockoutAPI['loadProject']>> & { revision: string }>(
        'project'
      )
      revision = result.revision
      return result
    },
    pickFile: (filters) =>
      new Promise((resolve) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = filters.flatMap((f) => f.extensions.map((e) => '.' + e)).join(',')
        input.oncancel = () => resolve(null)
        input.onchange = () => {
          const file = input.files?.[0]
          if (!file) return resolve(null)
          const id = crypto.randomUUID()
          uploads.set(id, file)
          resolve(id)
        }
        input.click()
      }),
    importAsset: (_, key) => upload('assets', key),
    importScan: (_, key) => upload('scans', key),
    importReference: (_, key) => upload('refs', key),
    readProjectFile: async (_, path) => (await request('file?path=' + encode(path))).arrayBuffer(),
    showFolder: async (path) => {
      await request('reveal?path=' + encode(path), '')
    },
    openExternal: async (href) => {
      if (!/^https?:\/\//.test(href)) return false
      window.open(href, '_blank', 'noopener,noreferrer')
      return true
    },
    exportBegin: (id, out, opts) => json('encoder/start', JSON.stringify({ id, out, ...opts })),
    exportFrame: (id, data) => json('encoder/frame?id=' + encode(id), data),
    exportEnd: async (id) => {
      const res = await json<{ code: number; log: string }>('encoder/end?id=' + encode(id), '')
      for (const notify of listeners) notify(id, res.code, res.log)
      return res.code === 0
    },
    exportCancel: async (id) => {
      await request('encoder/cancel?id=' + encode(id), '')
      for (const notify of listeners) notify(id, 1, 'cancelled')
      return true
    },
    onExportClosed: (cb) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    exportWriteFile: (path, data) => json('output?path=' + encode(path), data),
    exportConcat: (out, inputs) => json('concat', JSON.stringify({ out, inputs })),
    versions: async () => ({
      app: info.version,
      electron: '',
      node: '',
      platform: info.platform.isMac ? 'darwin' : info.platform.platform === 'windows' ? 'win32' : 'linux',
      productName: 'ShotCrew local staging'
    }),
    presetsList: () => json('presets'),
    presetSave: (name, data) => json('presets/save', JSON.stringify({ name, payload: JSON.parse(data) })),
    presetLoad: (id) => json('presets/load?id=' + encode(id)),
    presetDelete: (id) => json('presets/delete?id=' + encode(id), ''),
    onControlInvoke: () => () => {},
    controlResult: () => {},
    analyzeReference: async (key) => {
      uploads.delete(key)
      return { ok: false, error: 'Cloud reference analysis is unavailable in the offline workspace.' }
    }
  }
  return { api, folder }
}
