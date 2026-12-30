// AUTO-GENERATED from packages/contracts/src/flow-preview.ts — DO NOT EDIT DIRECTLY
// Validate without serializing through URL, which can rewrite signed links.
export function flowPreviewUrl(value:unknown):string|null {
  const raw=typeof value==='string'?value.trim():''
  if (!/^https?:\/\/[^/?#]/i.test(raw) || /[\\\s\p{Cc}]/u.test(raw)) return null
  try {
    const url=new URL(raw)
    return url.hostname && !url.username && !url.password?raw:null
  } catch { return null }
}
