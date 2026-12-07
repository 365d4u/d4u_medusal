import { test } from "node:test"
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { hash } from "bcryptjs"
import { verifyWordPressPassword } from "../src/modules/wordpress-auth/service"
test("Migrated WordPress 6.8 passwords accept the original password and reject alternatives",async()=>{
  const original='migration-fixture-password-\u4e2d\u6587'
  const stored='$wp'+await hash(createHmac('sha384','wp-sha384').update(original).digest('base64'),10)
  assert.equal(await verifyWordPressPassword(original,stored),true)
  assert.equal(await verifyWordPressPassword(original+'x',stored),false)
  assert.equal(await verifyWordPressPassword('x'.repeat(4097),stored),false)
  assert.equal(await verifyWordPressPassword(original,'not-a-wordpress-hash'),false)
})
