const fs = require('node:fs')
const path = require('node:path')

const backend = path.resolve(__dirname, '..')
const packages = path.resolve(backend, '../../packages')
const generated = path.join(backend, 'src/shared')
const header = '// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY\n'
const check = process.argv.includes('--check')
const packageNames = ['contracts', 'customization-core', 'db-migrate']

function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith('.')) return []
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
if (!fs.existsSync(packages)) {
  if (check) {
    console.error('Cannot check shared packages: packages/ is missing.')
    process.exit(1)
  }
  // Standalone deployments ship the entry points and their relative TypeScript dependencies.
  const required = new Set(packageNames.map(name => path.join(generated, name, 'index.ts')))
  for (const file of required) {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      console.error('Missing packages/ and incomplete src/shared/: ' + path.relative(backend, file))
      process.exit(1)
    }
    for (const [, specifier] of fs.readFileSync(file, 'utf8').matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+)['"]/g)) {
      required.add(path.resolve(path.dirname(file), specifier + '.ts'))
    }
  }
  console.log('Standalone backend: packages/ is absent. Using the shipped src/shared/ files.')
  return
}
for (const name of packageNames) {
  const source = path.join(packages, name, 'src')
  const target = path.join(generated, name)
  const stale = new Set(fs.existsSync(target) ? files(target) : [])
  for (const sourceFile of files(source)) {
    if (name === 'db-migrate' && sourceFile.endsWith('/cli.ts')) continue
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
} else if (differences.length) {
  console.log('Shared packages synced. Changed files: ' + differences.length)
} else {
  console.log('Shared packages in sync.')
}
