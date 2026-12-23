import {mount} from './window.js'

export const inject = ['commands','tools','agents']

// Не загружаем движок Playwright при старте DSH и не передаём окну окружение с ключами хоста.
export function apply(ctx) {
  mount(ctx, async options => {
    const {chromium} = await import('playwright-core')
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(SystemRoot|WINDIR|COMSPEC|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|PATH|ProgramFiles(?:\(x86\))?)$/i.test(name)))
    return chromium.launch({...options,env,handleSIGINT:false,handleSIGTERM:false,handleSIGHUP:false})
  })
}
