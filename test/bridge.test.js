import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import {createHash} from 'node:crypto'
import manifest from '../extension/manifest.json' with {type:'json'}
import {proof, site, nonce, port} from '../extension/protocol.js'
import {harness} from './harness.js'

const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0,32).replace(/./g,x=>String.fromCharCode(97+parseInt(x,16)))
const url = `ws://127.0.0.1:${port}/tab`

test('узкий набор разрешений и защищённые сайты', () => {
  assert.deepEqual(manifest.permissions, ['activeTab','scripting'])
  assert.equal(manifest.host_permissions, undefined)
  for (const value of ['file:///x','about:blank','http://test.org','chrome://settings','http://localhost.example.com']) assert.equal(site(value), null)
  assert.equal(site('https://example.com/a?token=x'), 'https://example.com')
})

test('привязка только через команду пользователя, разграничение агентов и автоматический отзыв', async t => {
  const h = await harness(t)
  assert.equal(h.command.recordInput, false)
  assert.equal((await h.run({action:'status'})).state, 'isolated')
  const foreign = new WebSocket(url, {origin:'https://example.com'})
  await once(foreign, 'error')
  const ws = new WebSocket(url, {origin:`chrome-extension://${id}`})
  t.after(() => ws.terminate())
  await once(ws,'open')
  const code = nonce(), challenge = nonce()
  ws.send(JSON.stringify({challenge, mac:await proof(code,'extension',challenge)}))
  const hello = JSON.parse((await once(ws,'message'))[0])
  assert.equal(hello.state, 'pending')
  assert.equal((await h.pair(nonce())).kind, 'error')
  const paired = once(ws,'message')
  const result = h.pair(code)
  assert.equal(JSON.parse((await paired)[0]).mac, await proof(code,'host',challenge))
  ws.send(JSON.stringify({state:'connected',origin:'https://example.com',control:false}))
  assert.equal((await result).kind,'success')
  assert.equal((await h.run({action:'status'})).control,false)
  assert.equal((await h.run({action:'status'},h.other)).state,'isolated')
  await assert.rejects(h.run({action:'snapshot'},h.other))
  await assert.rejects(h.run({action:'click',ref:'x'}))
  await assert.rejects(h.run({action:'evaluate'}))
  const closed = once(ws,'close')
  h.disposeAgent()
  await closed
  assert.equal((await h.pair(code,h.other)).kind,'error')
})
