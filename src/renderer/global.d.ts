import type { BlockoutAPI } from './bridge-types'

declare global {
  interface Window {
    blockout: BlockoutAPI
  }
}

export {}
