// Old snapshots may predate live account, catalog and payment changes.
export function requireLegacyImport(script: string, env = process.env) {
  if (env.BUSINESS_ENVIRONMENT !== 'test' || !['development','test'].includes(env.NODE_ENV ?? '') ||
      env.CONFIRM_LEGACY_IMPORT !== script) {
    throw new Error(`Legacy import disabled. Requires a test store, development/test NODE_ENV and CONFIRM_LEGACY_IMPORT=${script}`)
  }
}
