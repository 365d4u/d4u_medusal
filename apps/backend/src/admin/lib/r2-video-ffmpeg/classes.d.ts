export interface FFmpegProgressEvent {
  progress: number
  time: number
}

export class FFmpeg {
  loaded: boolean
  on(event: 'progress', callback: (event: FFmpegProgressEvent) => void): void
  on(event: 'log', callback: (event: { type: string; message: string }) => void): void
  off(event: 'progress' | 'log', callback: (...args: any[]) => void): void
  load(config?: { classWorkerURL?: string; coreURL?: string; wasmURL?: string; workerURL?: string }, options?: { signal?: AbortSignal }): Promise<boolean>
  exec(args: string[], timeout?: number, options?: { signal?: AbortSignal }): Promise<number>
  ffprobe(args: string[], timeout?: number, options?: { signal?: AbortSignal }): Promise<number>
  terminate(): void
  writeFile(path: string, data: Uint8Array | string, options?: { signal?: AbortSignal }): Promise<boolean>
  mount(fsType: string, options: Record<string, unknown>, mountPoint: string): Promise<boolean>
  unmount(mountPoint: string): Promise<boolean>
  readFile(path: string, encoding: 'utf8', options?: { signal?: AbortSignal }): Promise<string>
  readFile(path: string, encoding?: 'binary', options?: { signal?: AbortSignal }): Promise<Uint8Array>
  deleteFile(path: string, options?: { signal?: AbortSignal }): Promise<boolean>
  createDir(path: string, options?: { signal?: AbortSignal }): Promise<boolean>
}
