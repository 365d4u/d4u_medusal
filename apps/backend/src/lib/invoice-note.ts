export function validInvoiceEmail(value:string){
 return value.length<=254&&/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(value)
}
// User decision: Note is customer-visible text only, including email-looking
// lines. Unlike the old WordPress plugin it never controls email recipients.
export function parseInvoiceNote(note:unknown){
 return String(note||'').trim().replace(/\r\n|\r/g,'\n')
}
