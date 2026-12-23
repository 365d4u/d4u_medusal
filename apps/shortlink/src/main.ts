import { Pool } from 'pg'
import { configuration } from './config'
import { shortlinkServer } from './server'

const env = process.env
const connectionString = env.SHORTLINK_DATABASE_URL || env.DATABASE_URL
if (!connectionString) throw new Error('Missing database URL')
const db = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 3000, statement_timeout: 5000 })
db.on('error', () => console.error('Shortlink idle connection lost'))
const server = shortlinkServer(db, configuration(env))
server.listen(Number(env.SHORTLINK_PORT || 3020), env.SHORTLINK_HOST || '127.0.0.1')
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => server.close(() => void db.end()))
}
