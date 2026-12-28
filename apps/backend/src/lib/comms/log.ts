export function maskRecipient(to: string) {
  return to.includes('@') ? to.slice(0, 1) + '••••' + to.slice(to.lastIndexOf('@')) : '••••' + to.slice(-4)
}
