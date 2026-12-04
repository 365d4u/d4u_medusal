export function uploadR2Video(
  file: File,
  options: { endpoint: string; maxBytes: number; onStatus: (status: string) => void; signal?: AbortSignal },
): Promise<{ url: string; type: 'video' }>
