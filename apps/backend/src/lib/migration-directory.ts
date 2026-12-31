import { resolve } from 'node:path'

declare const WORKER_BUNDLE: boolean

export function migrationDirectory() {
  if (typeof WORKER_BUNDLE !== 'undefined' && WORKER_BUNDLE) return resolve(__dirname, 'migrations')
  // The backend release ships src/db next to the compiled .medusa/server tree.
  return resolve(__dirname, __dirname.endsWith('/.medusa/server/src/lib')
    ? '../../../../src/db/migrations' : '../db/migrations')
}
