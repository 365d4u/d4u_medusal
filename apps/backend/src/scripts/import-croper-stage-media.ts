// node .medusa/server/src/scripts/import-croper-stage-media.js --input <0600.ndjson> [--apply]
// Supply --hide-missing only with a complete export of all visible stages and products.
// Each 500-row transaction commits independently. Replay the file after a failed batch.
import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import { importCroperMedia } from '../modules/customer-account/croper-stage-media-import'

async function* records(file: FileHandle): AsyncGenerator<unknown> {
  for await (const line of file.readLines({ encoding:'utf8' })) {
    if (!line.trim()) continue
    let row: unknown
    try { row = JSON.parse(line) } catch { row = null }
    yield row
  }
}

export async function importFile(args: string[]) {
  const { values } = parseArgs({args, options:{
    input:{type:'string'}, apply:{type:'boolean'}, 'dry-run':{type:'boolean'}, 'hide-missing':{type:'boolean'},
  }})
  if (!values.input || !process.env.DATABASE_URL || (values.apply && values['dry-run'])) throw Error('Invalid options')
  const file = await open(values.input, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || (stat.mode & 0o7777) !== 0o600) throw Error('Expected private input')
    const db = new Client({connectionString:process.env.DATABASE_URL})
    try {
      await db.connect()
      return await importCroperMedia(db,records(file),{apply:values.apply,hideMissing:values['hide-missing']})
    } finally {
      await db.end()
    }
  } finally {
    await file.close()
  }
}

if (require.main === module) {
  importFile(process.argv.slice(2))
    .then(summary => console.log(JSON.stringify(summary)))
    .catch(() => {
      // Paths, rejected values and database errors must never enter the audit log.
      console.error(JSON.stringify({ error:'stage_media_import_failed' }))
      process.exitCode = 1
    })
}
