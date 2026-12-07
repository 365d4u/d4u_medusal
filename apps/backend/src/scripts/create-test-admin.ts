import fs from "node:fs"
import type { ExecArgs } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { createUserAccountWorkflow } from "@medusajs/medusa/core-flows"
export default async function createAdmin({container}:ExecArgs){
  const file=process.env.ADMIN_BOOTSTRAP_FILE
  if(!file)throw new Error("ADMIN_BOOTSTRAP_FILE required")
  const {email,password}=JSON.parse(fs.readFileSync(file,"utf8"))
  if((await container.resolve(Modules.USER).listUsers({email})).length)return
  const {authIdentity,error}=await container.resolve(Modules.AUTH).register("emailpass",{body:{email,password}})
  if(error||!authIdentity)throw new Error("Could not create administrator identity")
  await createUserAccountWorkflow(container).run({input:{authIdentityId:authIdentity.id,userData:{email,first_name:"365D4U",last_name:"Administrator"}}})
}
