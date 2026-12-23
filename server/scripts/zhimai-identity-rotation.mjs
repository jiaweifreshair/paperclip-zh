// Use Paperclip's own provider when moving existing managed identities to an
// independent local instance. Never log or return the decrypted private keys.
import { readFileSync, lstatSync } from 'node:fs'
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto'
import assert from 'node:assert/strict'
import { createLocalEncryptedCipher } from '../src/secrets/local-encrypted-provider.ts'

function open(file, write = false) {
  const st = lstatSync(file)
  assert(st.isFile() && st.uid === process.getuid() && !(st.mode & 0o077))
  process.env.PAPERCLIP_SECRETS_MASTER_KEY_FILE = file
  return write ? createLocalEncryptedCipher('write') : createLocalEncryptedCipher('read', {readOnly:true})
}
function validate(row, pem) {
  const key = createPrivateKey(pem)
  const actual = createPublicKey(key).export({type:'spki',format:'der'})
  const expected = createPublicKey(row.publicKey).export({type:'spki',format:'der'})
  assert(key.asymmetricKeyType==='ed25519' && actual.equals(expected))
  assert('sha256:' + createHash('sha256').update(actual).digest('base64url') === row.keyId)
}
try {
  const [target, source] = process.argv.slice(2)
  assert(!process.env.PAPERCLIP_SECRETS_MASTER_KEY && !process.stdout.isTTY && target)
  const reader = open(target)
  const legacy = source ? open(source) : null
  const writer = source ? open(target,true) : null
  const rows = JSON.parse(readFileSync(0, 'utf8'))
  const updates = []
  for(const row of rows){
    let current
    try { current=reader.decrypt(row.material) } catch {
      if(!legacy || !writer) throw Error()
      const value=legacy.decrypt(row.material)
      validate(row,value)
      const material=writer.encrypt(value)
      current=reader.decrypt(material)
      assert(current===value)
      updates.push({agentId:row.agentId,material})
    }
    validate(row,current)
  }
  process.stdout.write(JSON.stringify({verified:rows.length,updates}))
} catch {
  process.stderr.write('岗位身份核验未通过，停止变更。\n')
  process.exitCode=1
}
