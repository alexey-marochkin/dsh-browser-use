/** Провайдер Chromium через закреплённый Playwright MCP с on-demand загрузкой инструментов. */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateBrowserMcpConfig } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import { BrowserMcpSessionConfig, mountSessionMcp } from './session-mcp.js'
import { resolveChromeExecutable } from './chrome-path.js'

/** Идентификатор плагина в Cordis (совпадает со штатным провайдером). */
const name = 'experimental-browser-use-playwright-mcp'
/** Требуемые сервисы для сессионного MCP и проверки готовности промпта. */
const inject = ['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory']
/** Схема настроек провайдера с параметром toolLoading (по умолчанию on-demand). */
const Config = BrowserMcpSessionConfig

/**
 * Запустить Playwright MCP в контексте каждой живой сессии.
 * В режиме on-demand модель видит только mcp__playwright-mcp__load_tools и каталог, подгружая нужные инструменты.
 */
function apply(ctx, config) {
  validateBrowserMcpConfig(config)
  const cli = join(dirname(fileURLToPath(import.meta.resolve('@playwright/mcp/package.json'))), 'cli.js')
  const env = Object.fromEntries(Object.keys(process.env).filter(key => key.toUpperCase().startsWith('PLAYWRIGHT_MCP_')).map(key => [key, '']))
  const args = [cli, '--browser', 'chromium']
  if (config.mode === 'attach') args.push('--cdp-endpoint', config.endpoint)
  else {
    args.push('--isolated')
    if (config.headless) args.push('--headless')
    const executablePath = resolveChromeExecutable(config.executablePath)
    if (executablePath !== undefined) args.push('--executable-path', executablePath)
  }
  mountSessionMcp(ctx, {
    name: 'playwright-mcp',
    exclusive: config.mode === 'attach',
    command: process.execPath,
    args,
    env,
    toolLoading: config.toolLoading,
    catalogDescriptionMaxLength: config.catalogDescriptionMaxLength,
    excludeSubagents: config.excludeSubagents,
    respectPresetAllow: config.respectPresetAllow,
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}

export { Config, apply, inject, name }
