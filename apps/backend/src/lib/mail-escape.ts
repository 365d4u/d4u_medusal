// Keep email rendering independent of the management database and Medusa runtime.
const entities: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}

export function mailEscape(value: unknown) {
  return String(value ?? '').replace(/[&<>"']/g, character => entities[character])
}
