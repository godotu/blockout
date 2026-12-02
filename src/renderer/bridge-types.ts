// ShotCrew web adaptation, 2026. See NOTICE and MODIFICATIONS.md.
/**
 * Typed bridge surface the renderer sees as window.blockout. Originally the
 * Electron preload contract; the web build serves the same surface through
 * the local HTTP bridge (web-local.ts) or a host page (web-entry.ts).
 */

export interface PlatformInfo {
  platform: 'macos' | 'windows' | 'linux'
  isMac: boolean
  primaryModifier: '⌘' | 'Ctrl'
  alternateModifier: '⌥' | 'Alt'
  showInFolderLabel: 'Reveal in Finder' | 'Show in Folder'
}

export interface BlockoutAPI {
  readonly platform: PlatformInfo
  newProjectDialog(): Promise<{ folder: string; name: string } | null>
  openProjectDialog(): Promise<string | null>
  pickFile(filters: { name: string; extensions: string[] }[]): Promise<string | null>
  saveProject(folder: string, json: string): Promise<boolean>
  saveBackup(folder: string, json: string): Promise<boolean>
  loadProject(folder: string): Promise<{
    json: string | null
    backupJson: string | null
    backupNewer: boolean
    folder: string
  }>
  importAsset(folder: string, sourcePath: string): Promise<{ relativePath: string; name: string }>
  importReference(folder: string, sourcePath: string): Promise<{ relativePath: string; name: string }>
  readProjectFile(folder: string, relativePath: string): Promise<ArrayBuffer>
  showFolder(path: string): Promise<void>
  openExternal(url: string): Promise<boolean>
  exportBegin(
    jobId: string,
    outPath: string,
    opts: { fps: number; width: number; height: number; framesExpected: number }
  ): Promise<boolean>
  exportFrame(jobId: string, png: ArrayBuffer): Promise<boolean>
  exportEnd(jobId: string): Promise<boolean>
  exportCancel(jobId: string): Promise<boolean>
  exportWriteFile(path: string, data: ArrayBuffer | string): Promise<boolean>
  exportConcat(outPath: string, inputPaths: string[]): Promise<{ ok: boolean; error?: string }>
  onExportClosed(cb: (jobId: string, code: number, log: string) => void): () => void
  versions(): Promise<{
    app: string
    electron: string
    node: string
    platform: NodeJS.Platform
    productName: string
  }>
  /** Stage presets: reusable staging setups saved in Blockout's platform config directory. */
  presetsList(): Promise<{ id: string; name: string; savedAt: string; entityCount: number }[]>
  presetSave(name: string, json: string): Promise<{ ok: boolean; id?: string; error?: string }>
  presetLoad(id: string): Promise<string | null>
  presetDelete(id: string): Promise<boolean>
  /** Agent control server (MCP): renderer receives actions, replies with results. */
  onControlInvoke(
    cb: (id: string, action: string, params: unknown) => void
  ): () => void
  controlResult(id: string, result: { ok: boolean; data?: unknown; error?: string }): void
}
