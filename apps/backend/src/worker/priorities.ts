// Smaller numbers run first. Queue names serialize work, so keep cardinality
// bounded (domain + lane, never an order/customer ID).
export const PRIORITY_CRITICAL = 10 // OTP, receipts
export const PRIORITY_HIGH = 20 // order notifications
export const PRIORITY_STANDARD = 50 // analytics
export const PRIORITY_LOW = 80 // maintenance
