import {existsSync} from 'node:fs'
import {join} from 'node:path'

// Ищет установленный Chrome в стандартных каталогах Windows (системный и пользовательский).
// Если preferred задан и существует — используется он; если ничего не найдено, возвращается undefined (выбор Playwright).
export function resolveChromeExecutable(preferred) {
  if (preferred && existsSync(preferred)) return preferred
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
  for (const root of roots) {
    const candidate = join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}
