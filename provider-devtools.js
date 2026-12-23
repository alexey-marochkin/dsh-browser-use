/** Провайдер Chrome DevTools MCP с on-demand загрузкой инструментов. */
import { fileURLToPath } from 'node:url'
import { validateBrowserMcpConfig } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import { BrowserMcpSessionConfig, mountSessionMcp } from './session-mcp.js'
import { resolveChromeExecutable } from './chrome-path.js'

/** Идентификатор плагина в Cordis (совпадает со штатным провайдером). */
const name = 'experimental-browser-use-chrome-devtools-mcp'
/** Требуемые сервисы для сессионного MCP и проверки готовности промпта. */
const inject = ['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory']
/** Схема настроек провайдера с параметром toolLoading (по умолчанию on-demand). */
const Config = BrowserMcpSessionConfig

/**
 * Запустить Chrome DevTools MCP в контексте каждой живой сессии.
 * В режиме on-demand в список инструментов сразу попадает только загрузчик load_tools.
 */
function apply(ctx, config) {
  validateBrowserMcpConfig(config)
  const args = [fileURLToPath(import.meta.resolve('chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js')), '--no-usage-statistics']
  if (config.mode === 'attach') args.push(/^wss?:/u.test(config.endpoint) ? '--ws-endpoint' : '--browser-url', config.endpoint)
  else {
    args.push('--isolated', `--headless=${String(config.headless)}`)
    const executablePath = resolveChromeExecutable(config.executablePath)
    if (executablePath !== undefined) args.push('--executable-path', executablePath)
  }
  mountSessionMcp(ctx, {
    name: 'chrome-devtools-mcp',
    exclusive: config.mode === 'attach',
    command: process.execPath,
    args,
    toolLoading: config.toolLoading,
    catalogDescriptionMaxLength: config.catalogDescriptionMaxLength,
    excludeSubagents: config.excludeSubagents,
    respectPresetAllow: config.respectPresetAllow,
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}

export { Config, apply, inject, name }
