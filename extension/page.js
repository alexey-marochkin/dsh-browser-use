// Выполняется только в изолированном мире главного документа. Нет доступа к коду сайта по строке.
export function operate(origin, key, control, request, expires) {
  if (location.origin !== origin || window !== top || Date.now() >= expires) return {error:'changed'}
  const {action, offset, ref, value} = request
  if (action === 'check') return {ready:true}
  const selector = 'button,a[href],input,textarea,select,summary,[role="button"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="option"],[role="menuitem"],[role="tab"]'
  // Служебные и чувствительные поля не участвуют ни в чтении, ни в записи.
  const excluded = '[hidden],[inert],[aria-hidden="true"],[contenteditable],input[type="password"],input[type="hidden"],input[type="file"],[autocomplete*="password" i],[autocomplete~="one-time-code" i],[autocomplete*="cc-" i]'
  const safe = el => !el.closest(excluded) &&
    el.isConnected && el.checkVisibility({opacityProperty:true,visibilityProperty:true}) && el.getClientRects().length > 0
  const compact = str => str?.replace(/\s+/gu,' ').trim().slice(0,160) || ''
  const caption = el => el && safe(el) && !el.querySelector('textarea,[contenteditable]') ? el.innerText : ''
  const label = el => compact(el.getAttribute('aria-label') || caption(el.labels?.[0]) || el.placeholder ||
    (el.matches('select,textarea,input') ? '' : caption(el)) || el.title)
  const stamp = el => JSON.stringify([el.tagName,el.type,el.name,el.id,el.getAttribute('role'),label(el),el.checked,el.getAttribute('aria-checked'),el.getAttribute('href'),el.value])
  const blocked = el => el.matches(':disabled,[readonly]') || Boolean(el.closest('[aria-disabled="true"]'))
  if (action === 'snapshot') {
    const token = crypto.randomUUID().replaceAll('-','')
    const items = [], nodes = new Map()
    const documentUrl = location.href
    let index = 0, size = 0, more = false
    for (const el of document.querySelectorAll(selector)) {
      if (!safe(el)) continue
      if (index++ < offset) continue
      const handle = `${token}:${items.length}`
      const item = {ref:handle,role:el.getAttribute('role') || el.type || el.localName,label:label(el)}
      if (blocked(el)) item.disabled = true
      if (el.matches('[type="radio"],[type="checkbox"],[aria-checked]')) item.checked = el.checked ?? el.getAttribute('aria-checked')
      if (el instanceof HTMLSelectElement) item.options = Array.from(el.options).slice(0,50).map(o=>compact(o.label))
      const bytes = JSON.stringify(item).length
      if (items.length >= 100 || size + bytes > 12000) { more = true; break }
      size += bytes
      items.push(item)
      nodes.set(handle, {el,signature:stamp(el)})
    }
    globalThis[key] = {nodes,documentUrl}
    // Не читаем значения полей и содержимое редакторов. Текст выводим отдельно от подписей элементов.
    const walker = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
    let text = '', node
    while ((node = walker.nextNode()) && text.length < 5000) {
      const el = node.parentElement
      if (el && !el.closest('input,textarea,select,script,style,noscript,[contenteditable]') && node.textContent.trim() && safe(el)) text += compact(node.textContent) + '\n'
    }
    return {text, truncated:Boolean(node), items, next:more ? offset + items.length : null, focused:document.hasFocus()}
  }
  if (!control || !['click','fill','select'].includes(action)) return {error:'denied'}
  const snapshot = globalThis[key]
  const target = snapshot?.nodes.get(ref)
  delete globalThis[key]
  if (!target || snapshot.documentUrl !== location.href) return {error:'stale'}
  const {el,signature} = target
  if (!safe(el) || blocked(el) || stamp(el) !== signature) return {error:'stale'}
  if (document.hasFocus()) return {error:'foreground'}
  if (action === 'click') {
    const link = el.closest('a,area')
    const base = document.querySelector('base[target]')?.target
    if (link && (link.origin !== origin || link.hasAttribute('download') || (link.target || base || '_self') !== '_self')) return {error:'denied'}
    if (el.form && el.type==='submit' && (new URL(el.getAttribute('formaction') || el.form.action,document.baseURI).origin !== origin || (el.formTarget || el.form.target || base || '_self') !== '_self')) return {error:'denied'}
    if (el.matches('input:not([type="checkbox"],[type="radio"],[type="button"],[type="submit"]),textarea,[formtarget]:not([formtarget="_self"])')) return {error:'denied'}
    el.click()
  } else {
    if (typeof value !== 'string' || value.length > 2000) return {error:'denied'}
    if (action === 'select') {
      if (!(el instanceof HTMLSelectElement) || el.multiple) return {error:'denied'}
      const matches = Array.from(el.options).filter(o=>compact(o.label)===value && !o.matches(':disabled'))
      if (matches.length !== 1) return {error:'ambiguous'}
      el.selectedIndex = matches[0].index
    } else {
      const type = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
      if (!(el instanceof type) || !['text','search','url','email','number','textarea'].includes(el.type)) return {error:'denied'}
      Object.getOwnPropertyDescriptor(type.prototype,'value').set.call(el,value)
    }
    for (const type of ['input','change']) el.dispatchEvent(new Event(type,{bubbles:true}))
  }
  return {dispatched:true}
}
