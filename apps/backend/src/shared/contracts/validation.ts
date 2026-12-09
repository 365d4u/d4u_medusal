// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { ContractValidationError, type ContractErrorCode } from './errors'

export function optionalBoolean(value: unknown, field: string, code: ContractErrorCode): boolean | undefined {
  if (value === undefined || typeof value === 'boolean') return value
  throw new ContractValidationError(code, field + ' must be a boolean', { field })
}

/** Timestamps require an explicit UTC offset. Expiry dates may also use UTC midnight. */
export function isValidIsoDateTime(value: unknown, allowDateOnly = false): value is string {
  if (typeof value !== 'string') return false
  const match = /^(\d{4}-\d{2}-\d{2})(T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(value)
  if (!match || (!allowDateOnly && !match[2]) || !Number.isFinite(Date.parse(value))) return false
  // Date.parse normalizes invalid days such as February 30.
  return new Date(match[1]).toISOString().slice(0, 10) === match[1]
}
