import {lifetime, nonce, pairing, port, proof, site} from './protocol.js'
import {operate} from './page.js'

let current, failure

// Окно расширения получает команду только до первого успешного сопряжения.
function status() {
  if (!current) return failure ? {state:'error',error:failure} : {state:'idle'}
  const {origin,tabId,control,expires,code} = current
  return {origin,tabId,control,expires,...(code ? {state:'pending',command:`/browser-tab ${code}`} : {state:'connected'})}
}

// Обрыв связи не должен автоматически подключать другую вкладку или другой чат.
function end(s, error) {
  if (!s || current !== s) return
  current = undefined
  failure = error
  clearInterval(s.pulse)
  clearTimeout(s.timer)
  s.socket?.close()
  s.ready?.()
  chrome.action.setBadgeText({text:''})
}

// activeTab разрешает только переданную пользователем страницу; дополнительно сверяем origin внутри документа.
async function page(s, request) {
  const tab = await chrome.tabs.get(s.tabId)
  if (current !== s || tab.incognito || site(tab.url) !== s.origin || Date.now()>=s.expires) return {error:'changed'}
  if (tab.active && !['check','snapshot'].includes(request.action)) return {error:'foreground'}
  const target = {tabId:s.tabId,...(s.documentId ? {documentIds:[s.documentId]} : {})}
  const [frame] = await chrome.scripting.executeScript({target,world:'ISOLATED',func:operate,
    args:[s.origin,s.key,s.control,request,s.expires]})
  if (!frame?.result || (s.documentId && frame.documentId !== s.documentId)) return {error:'changed'}
  s.documentId = frame.documentId
  if (request.action==='snapshot') frame.result.background = !tab.active && !frame.result.focused
  return frame.result
}

// Содержимое вкладки не отправляется до проверки ответного доказательства DSH.
async function receive(s, message) {
  if (current !== s || message.state==='pong') return
  if (s.code) {
    if (message.state==='pending' && s.ready) {
      clearTimeout(s.timer)
      s.timer = setTimeout(()=>end(s,'expired'),s.expires-Date.now())
      s.ready()
      s.ready = null
      return
    }
    if (s.ready || !message.mac || message.mac !== await proof(s.code,'host',s.challenge)) return end(s,'denied')
    if (!(await page(s,{action:'check'})).ready || current !== s) return end(s,'changed')
    s.code = null
    s.expires = Date.now()+lifetime
    clearTimeout(s.timer)
    s.timer = setTimeout(()=>end(s,'expired'),lifetime)
    chrome.action.setBadgeText({text:s.control?'RW':'R'})
    s.socket.send(JSON.stringify({state:'connected',origin:s.origin,control:s.control}))
    return
  }
  if (!message.id || !['snapshot','click','fill','select'].includes(message.action) || (message.action!=='snapshot' && !s.control)) return end(s,'denied')
  const data = await page(s,message)
  if (current!==s || data.error==='changed') return end(s,'changed')
  s.socket.send(JSON.stringify({id:message.id,data}))
}

// Только нажатие в собственном popup выбирает вкладку, права и время начала.
async function start({tabId,origin,control}) {
  if (current) return
  const [tab] = await chrome.tabs.query({active:true,lastFocusedWindow:true})
  if (current) return
  if (!tab || tab.id!==tabId || tab.incognito || !origin || site(tab.url)!==origin) { failure = 'changed'; return }
  const s = current = {tabId,origin,control:control===true,code:nonce(),key:nonce(),challenge:nonce(),expires:Date.now()+pairing}
  try {
    if (!(await page(s,{action:'check'})).ready) return end(s,'denied')
    const mac = await proof(s.code,'extension',s.challenge)
    if (current!==s) return
    const socket = s.socket = new WebSocket(`ws://127.0.0.1:${port}/tab`)
    const ready = new Promise(resolve=>{s.ready=resolve})
    s.timer = setTimeout(()=>end(s,'unavailable'),4000)
    socket.onopen = () => socket.send(JSON.stringify({challenge:s.challenge,mac}))
    socket.onerror = () => end(s,s.ready?'unavailable':'lost')
    socket.onclose = event => end(s,event.code===1000 ? undefined : event.code===4001 ? 'expired' : s.ready?'unavailable':'lost')
    socket.onmessage = async ({data}) => {
      try { await receive(s,JSON.parse(data)) } catch { end(s,'lost') }
    }
    // Обмен поддерживает срок жизни service worker только во время явного доступа.
    s.pulse = setInterval(()=>{
      if (Date.now()>=s.expires) end(s,'expired')
      else if (socket.readyState===WebSocket.OPEN) socket.send('{"state":"ping"}')
    },20000)
    await ready
  } catch { end(s,'denied') }
}

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if (sender.id !== chrome.runtime.id || sender.url!==chrome.runtime.getURL('popup.html')) return false
  if (message.action==='start') {
    start(message).then(()=>reply(status()),()=>reply({state:'error',error:'denied'}))
    return true
  }
  if (message.action==='stop') end(current)
  reply(status())
  return false
})
chrome.tabs.onRemoved.addListener(id=>{ if (id===current?.tabId) end(current,'changed') })
chrome.tabs.onUpdated.addListener((id,change)=>{
  if (id===current?.tabId && (change.status==='loading' || (change.url && site(change.url)!==current.origin))) end(current,'changed')
})
