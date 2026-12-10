// Print the local source closure of the Feishu release entry points, including
// re-exports, import(), and CommonJS require() in lazily executed functions.
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const root = process.cwd()
const options = { moduleResolution: ts.ModuleResolutionKind.Node16, resolveJsonModule: true }
const pending = process.argv.slice(2).map(file => path.resolve(root, file))
const files = new Set()
while (pending.length) {
  const file = pending.pop()
  if (files.has(file)) continue
  files.add(file)
  const imports = ts.preProcessFile(fs.readFileSync(file, 'utf8'), true, true).importedFiles
  for (const { fileName } of imports) {
    if (!fileName.startsWith('.')) continue
    const resolved = ts.resolveModuleName(fileName, file, options, ts.sys).resolvedModule
    if (!resolved || !resolved.resolvedFileName.startsWith(root + path.sep))
      throw new Error('Missing local release dependency ' + fileName + ' in ' + path.relative(root, file))
    pending.push(resolved.resolvedFileName)
  }
}
console.log(JSON.stringify([...files].map(file => path.relative(root, file)).sort()))
