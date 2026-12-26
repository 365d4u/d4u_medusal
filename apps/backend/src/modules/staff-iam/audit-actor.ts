// For authenticated operations outside normal admin middleware. Never used for authorization.
type AuditActor = { user_id:string, open_id?:string, name?:string }
const verified = new WeakMap<object,AuditActor>()
export function noteAuditActor(req:object, actor:AuditActor) {
  verified.set(req,{user_id:actor.user_id,open_id:actor.open_id,name:actor.name})
}
export const auditActor = (req:object) => verified.get(req)

export const auditName = (name:unknown) =>
  typeof name==='string' && /^[\p{L}\p{M} .·'-]{1,100}$/u.test(name) && /\p{L}/u.test(name) ? name : null
