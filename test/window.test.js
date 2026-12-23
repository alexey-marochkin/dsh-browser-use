import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import test from 'node:test'
import {chromium} from 'playwright-core'
import {mount} from '../window.js'

// Запускаем ту же регистрацию без профиля DSH. Тестовые окна не перекрывают рабочий стол.
function fixture(t) {
  const owner={id:'a'}, other={id:'b'}, launches=[], browsers=[]
  const agents=new Map([[owner.id,owner],[other.id,other]])
  let command,tool,cleanup,dispose,event
  mount({agents,commands:{register:c=>{command=c}},tools:{register:x=>{tool=x}},
    effect(fn){cleanup=fn()},on(name,fn){if(name==='session/event') event=fn;else {assert.equal(name,'agent/disposed');dispose=fn}}},async options=>{
    launches.push(options)
    const b=await chromium.launch({...options,headless:true})
    browsers.push(b)
    return b
  })
  t.after(()=>cleanup())
  const call=(args,agent=owner)=>tool.execute(args,{agent,signal:AbortSignal.timeout(15000)})
  const cmd=rawInput=>command.handler({agent:owner,rawInput,signal:AbortSignal.timeout(15000)})
  const message=(text,agent=owner,kind='user',surfaceOp='append')=>event({id:agent.id},{type:'user/message',surfaceOp,
    data:{role:'user',source:{kind},content:[{type:'text',text}]}})
  return {owner,other,launches,browsers,call,cmd,agents,dispose,cleanup,message}
}

// Данные ручного входа не передаются в результат команды и не попадают в снимок.
test('видимое окно: ручной вход, управление, изоляция чатов и закрытие', {timeout:45000}, async t=>{
  const h=fixture(t)
  const http=createServer((req,res)=>{
    if(req.url.startsWith('/login')) res.setHeader('Set-Cookie','session=demo; HttpOnly; Path=/')
    res.setHeader('Content-Type','text/html; charset=utf-8')
    res.end(`<h1>${req.headers.cookie?'Рабочая область':'Вход'}</h1>
      <label>Имя <input value="hidden-name"></label><input type=password aria-label="Пароль" value="hidden-pass">
      <input autocomplete=one-time-code value="hidden-otp"><a href="/?secret=hidden-url">Ссылка</a>
      <select aria-label="Версия"><option>A</option><option>B</option></select>
      <button onclick="this.textContent='Готово'">Применить</button>`)
  }).listen(0,'127.0.0.1')
  t.after(()=>http.close())
  await once(http,'listening')
  const url=`http://127.0.0.1:${http.address().port}/`
  assert.equal((await h.call({action:'status'})).state,'closed')
  assert.equal((await h.cmd('status')).kind,'success')
  assert.equal((await h.cmd('bad')).kind,'error')
  for(const target of ['file:///C:/test','javascript:void(0)','https://user:pass@example.org'])
    await assert.rejects(h.call({action:'open',url:target}))
  assert.equal(h.launches.length,0)
  const first=await h.call({action:'login',url:url+'login?hidden-query'})
  assert.equal(first.state,'paused')
  assert.doesNotMatch(JSON.stringify(first),/hidden|Пароль/)
  assert.equal(h.launches.length,1)
  assert.equal(h.launches[0].headless,false)
  assert.equal(h.launches[0].chromiumSandbox,true)
  const page=h.browsers[0].contexts()[0].pages()[0]
  await page.goto(url)
  const snap=async()=>h.call({action:'snapshot'})
  h.message('Не готово')
  h.message('Готово',h.other)
  h.message('Готово',h.owner,'goal')
  h.message('Готово',h.owner,'user',{op:'replace'})
  assert.equal((await h.call({action:'status'})).state,'paused')
  for(const action of ['snapshot','click','fill','select','open','login','ready','close'])
    await assert.rejects(h.call({action,url}))
  h.message('Готово!')
  assert.equal((await h.call({action:'status'})).state,'visible')
  assert.doesNotMatch((await h.cmd('status')).text,/Войдите/)
  const find=async label=>{const tree=await snap();return tree.items.find(x=>x.label===label && x.ref).ref}
  const state=JSON.stringify(await snap())
  assert.match(state,/Рабочая область/)
  assert.doesNotMatch(state,/hidden-|session=demo/)
  const password=await find('Пароль')
  await assert.rejects(h.call({action:'fill',ref:password,value:'bad'}))
  const stale=await find('Имя')
  await snap()
  await assert.rejects(h.call({action:'fill',ref:stale,value:'bad'}))
  assert.ok((await h.call({action:'fill',ref:await find('Имя'),value:'test'})).dispatched)
  assert.equal(await page.locator('input').first().inputValue(),'test')
  await h.call({action:'select',ref:await find('Версия'),value:'B'})
  assert.equal(await page.locator('select').inputValue(),'B')
  const button=await find('Применить')
  await h.call({action:'open',url},h.other)
  assert.match(JSON.stringify(await h.call({action:'snapshot'},h.other)),/Вход/)
  await assert.rejects(h.call({action:'click',ref:button},h.other))
  await h.call({action:'click',ref:button})
  assert.match(JSON.stringify(await snap()),/Готово/)
  assert.match((await h.cmd('visible')).text,/Готово/)
  await assert.rejects(snap())
  assert.equal((await h.cmd('ready')).kind,'success')
  assert.match(JSON.stringify(await snap()),/Готово/)
  assert.equal(h.launches.length,2)
  assert.equal((await h.cmd('off')).kind,'success')
  assert.equal(h.browsers[0].isConnected(),false)
  assert.equal(h.browsers[1].isConnected(),true)
  await h.dispose({agent:h.other})
  assert.equal(h.browsers[1].isConnected(),false)
})

// Повторное использование id не даёт старому или новому агенту унаследовать сеанс.
test('закрытие вручную, смена агента и выгрузка плагина', {timeout:30000}, async t=>{
  const h=fixture(t)
  assert.match((await h.cmd('visible')).text,/этой же вкладке/)
  assert.equal((await h.call({action:'status'})).state,'paused')
  await h.browsers[0].contexts()[0].pages()[0].close()
  assert.equal((await h.call({action:'status'})).state,'closed')
  await h.call({action:'open'})
  const next={id:h.owner.id}
  h.agents.set(next.id,next)
  await assert.rejects(h.call({action:'snapshot'}))
  assert.equal((await h.call({action:'status'},next)).state,'closed')
  await h.cleanup()
  assert.ok(h.browsers.every(b=>!b.isConnected()))
})
