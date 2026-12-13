export function businessEnvironment() {
  return process.env.BUSINESS_ENVIRONMENT || (process.env.NODE_ENV === 'production' ? 'production' : 'test')
}
