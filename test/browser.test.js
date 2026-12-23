import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import test from 'node:test'
import {chromium} from 'playwright-core'
import {harness} from './harness.js'

const ext = fileURLToPath(new URL('../extension',import.meta.url))
const id = 'kelanheehapfaeldlmblhdiokcenpoom'

// Chromium не включает popup расширения в context.pages(). Читаем именно этот живой target.
async function openPanel(session,targetId) {
  await session.send('Extensions.triggerAction',{id,targetId})
  for (let n=0;n<40;n++) {
    const {targetInfos} = await session.send('Target.getTargets')
    const panel = targetInfos.find(x=>x.type==='page' && x.url===`chrome-extension://${id}/popup.html`)
    if (panel) {
      const {sessionId} = await session.send('Target.attachToTarget',{targetId:panel.targetId,flatten:false})
      let counter = 0
      return async expression=>{
        const seq = ++counter
        const response = new Promise((resolve,reject)=>{
          const timer = setTimeout(()=>reject(new Error('Нет ответа панели')),3000)
          const listen = e=>{
            if (e.sessionId!==sessionId) return
            const msg = JSON.parse(e.message)
            if (msg.id!==seq) return
            session.off('Target.receivedMessageFromTarget',listen)
            clearTimeout(timer)
            if (msg.error || msg.result?.exceptionDetails) reject(new Error('Ошибка панели'))
            else resolve(msg.result.result.value)
          }
          session.on('Target.receivedMessageFromTarget',listen)
        })
        const message = JSON.stringify({id:seq,method:'Runtime.evaluate',params:{expression,returnByValue:true}})
        await session.send('Target.sendMessageToTarget',{sessionId,message})
        return response
      }
    }
    await delay(50)
  }
  throw new Error('Всплывающее окно не открылось')
}

// Временный профиль, локальный сайт с синтетическим входом и настоящее расширение, без рабочих cookies.
test('доступ к одной фоновой вкладке, изоляция, контроль и отзыв', {timeout:45000}, async t => {
  const h = await harness(t)
  const server = createServer((req,res)=>{
    res.setHeader('content-type','text/html; charset=utf-8')
    if (req.url==='/login') res.setHeader('set-cookie','fixture=yes; HttpOnly; SameSite=Strict; Path=/')
    res.end(req.headers.cookie!=='fixture=yes'?'Anonymous':`<h1>Signed in</h1><input type=password value=NEVER>
      <label>Name <input value=NOTEXPORTED></label><div hidden>SECRET</div><textarea>HIDDENFIELD</textarea>
      <button onclick="this.textContent='Saved'">Save</button><select aria-label="Choice"><option>One</option><option>Two</option></select>`)
  }).listen(0,'127.0.0.1')
  t.after(()=>server.close())
  await once(server,'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  const context = await chromium.launchPersistentContext('',{executablePath:process.env.CHROMIUM_TEST,headless:true,
    args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`,'--enable-unsafe-extension-debugging','--no-proxy-server']})
  t.after(()=>context.close())
  context.setDefaultTimeout(4000)
  const page = context.pages()[0]
  await page.goto(origin+'/login')
  await page.goto(origin+'/private?redacted=true')
  const isolated = await context.browser().newContext()
  const clean = await isolated.newPage()
  await clean.goto(origin+'/private')
  assert.equal(await clean.innerText('body'),'Anonymous')
  await isolated.close()
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
  assert.equal(worker.url(),`chrome-extension://${id}/worker.js`)
  const browserSession = await context.browser().newBrowserCDPSession()
  const {targetInfos} = await browserSession.send('Target.getTargets',{filter:[{type:'tab'}]})
  const {targetId} = targetInfos.find(x=>x.url===page.url()) || targetInfos[0]
  await page.bringToFront()
  const popup = await openPanel(browserSession,targetId)
  // Не выводим в лог команду, даже для синтетического теста.
  async function state(name) {
    for (let i=0;i<60;i++) {
      if (await popup(`document.querySelector('#status')?.dataset.state==='${name}'`)) return
      await delay(50)
    }
    throw new Error(`Вместо ${name}: `+await popup(`document.querySelector('#error').textContent`))
  }
  await state('idle')
  assert.equal(await popup(`document.querySelector('#control').checked`),false)
  assert.equal(await popup(`document.querySelector('#origin').innerText`),origin)
  await popup(`document.querySelector('#start').click()`)
  await state('pending')
  const code = await popup(`document.querySelector('#command').value.split(' ')[1]`)
  assert.equal((await h.pair(code)).kind,'success')
  assert.equal((await h.pair(code,h.other)).kind,'error')
  const snap = await h.run({action:'snapshot'})
  assert.match(snap.text,/Signed in/)
  assert.doesNotMatch(JSON.stringify(snap),/SECRET|NOTEXPORTED|NEVER|HIDDENFIELD|fixture|redacted/)
  await assert.rejects(h.run({action:'click',ref:snap.items[0].ref}),/чтение/)
  await state('connected')
  assert.equal((await h.pair('off')).kind,'success')
  await state('idle')
  assert.equal(await popup(`document.querySelector('#error').textContent`),'')
  await popup(`document.querySelector('#start').click()`)
  await state('pending')
  await popup(`document.querySelector('#stop').click()`)
  await state('idle')
  assert.equal((await h.run({action:'status'})).state,'isolated')
  await popup(`document.querySelector('#control').click();document.querySelector('#start').click()`)
  await state('pending')
  assert.equal(await popup(`document.querySelector('#background').hidden`),false)
  assert.equal(await popup(`document.body.scrollWidth <= 368 && document.body.scrollHeight <= 600`),true)
  assert.equal((await h.pair(await popup(`document.querySelector('#command').value.split(' ')[1]`))).kind,'success')
  const active = await h.run({action:'snapshot'})
  assert.equal((await h.run({action:'click',ref:active.items.find(x=>x.label==='Save').ref})).error,'foreground')
  // Отключаем эмуляцию фокуса Playwright. В headless Chromium невидимая вкладка может остаться visible.
  const tabSession = await context.newCDPSession(page)
  await tabSession.send('Emulation.setFocusEmulationEnabled',{enabled:false})
  const front = await context.newPage()
  await front.goto(origin+'/elsewhere')
  await front.bringToFront()
  const activeId = () => worker.evaluate(async()=> (await chrome.tabs.query({active:true}))[0].id)
  const untouched = await activeId()
  // Обновление снимка отменяет прежние ссылки, а действия не должны переводить фокус на переданную вкладку.
  const get = async label => (await h.run({action:'snapshot'})).items.find(x=>x.label===label).ref
  const old = await get('Save')
  await get('Save')
  assert.equal((await h.run({action:'click',ref:old})).error,'stale')
  assert.ok((await h.run({action:'fill',ref:await get('Name'),value:'QA'})).dispatched)
  assert.equal(await page.inputValue('input:not([type=password])'),'QA')
  assert.ok((await h.run({action:'select',ref:await get('Choice'),value:'Two'})).dispatched)
  assert.equal(await page.inputValue('select'),'Two')
  assert.ok((await h.run({action:'click',ref:await get('Save')})).dispatched)
  assert.equal(await page.innerText('button'),'Saved')
  assert.equal(await front.innerText('button'),'Save')
  assert.equal(await activeId(),untouched)
  assert.equal(await page.evaluate(()=>document.hasFocus()),false)
  await page.reload()
  for (let i=0;i<30 && (await h.run({action:'status'})).state==='connected'; i++) await delay(50)
  assert.equal((await h.run({action:'status'})).state,'isolated')
  assert.ok(!page.isClosed())
})
