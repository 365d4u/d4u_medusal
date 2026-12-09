const fs = require('node:fs')
const path = require('node:path')

const backend = path.resolve(__dirname, '..')
const packages = path.resolve(backend, '../../packages')
const generated = path.join(backend, 'src/shared')
const header = '// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY\n'
const check = process.argv.includes('--check')

function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const location = path.join(directory, entry.name)
    return entry.isDirectory() ? files(location) : [location]
  }).sort()
}

function generatedContent(sourceFile, targetFile, packageName) {
  const bytes = fs.readFileSync(sourceFile)
  if (!sourceFile.endsWith('.ts')) return bytes
  let code = bytes.toString('utf8')
  if (packageName === 'customization-core') {
    let targetImport = path.relative(path.dirname(targetFile), path.join(generated, 'contracts/index'))
    targetImport = targetImport.split(path.sep).join('/')
    code = code.replace(
      /((?:\bfrom\s+|\b(?:require|import)\s*\(\s*|\bimport\s+))(['"])(?:(?:\.\.\/)+contracts\/src\/index|@d4u\/contracts)\2/g,
      (_, prefix, quote) => prefix + quote + targetImport + quote
    )
  }
  return Buffer.from(header + code)
}

const differences = []
for (const name of ['contracts', 'customization-core']) {
  const source = path.join(packages, name, 'src')
  const target = path.join(generated, name)
  const stale = new Set(fs.existsSync(target) ? files(target) : [])
  for (const sourceFile of files(source)) {
    const targetFile = path.join(target, path.relative(source, sourceFile))
    const content = generatedContent(sourceFile, targetFile, name)
    stale.delete(targetFile)
    if (fs.existsSync(targetFile) && fs.readFileSync(targetFile).equals(content)) continue
    differences.push(path.relative(backend, targetFile))
    if (!check) {
      fs.mkdirSync(path.dirname(targetFile), { recursive: true })
      fs.writeFileSync(targetFile, content)
    }
  }
  for (const targetFile of stale) {
    differences.push(path.relative(backend, targetFile))
    if (!check) fs.unlinkSync(targetFile)
  }
}

if (check && differences.length) {
  console.error('Shared package drift. Run npm run sync:shared.\n' + differences.join('\n'))
  process.exitCode = 1
} else {
  console.log('Shared packages in sync.')
}
