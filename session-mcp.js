/**
 * Сессионный MCP-монтаж браузерного провайдера с загрузкой инструментов по требованию.
 * Логика повторяет mountSessionMcp из @deepseek-ai/dsh-experimental-browser-use-runtime/mcp,
 * но дополнительно передаёт в dsh-mcp-client параметры toolLoading и catalogDescriptionMaxLength.
 * @module
 */
import Schema from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { createScope } from '@deepseek-ai/dsh-scope'
import { BrowserSessionError, SessionResources } from '@deepseek-ai/dsh-experimental-browser-use-runtime'
import { ToolContextUnavailableError, ToolRegistryUnavailableError } from '@deepseek-ai/dsh-tools'

/** Поля экономии контекста: по умолчанию инструменты подгружаются через load_tools, а не все сразу. */
const toolLoadingField = Schema.union([Schema.const('on-demand'), Schema.const('eager')]).default('on-demand')
  .description('on-demand: expose only load_tools plus a short catalog; eager: register every browser tool immediately')
const catalogDescriptionMaxLengthField = Schema.number().min(4).default(160)
  .description('Maximum characters per tool summary in the on-demand catalog')
const excludeSubagentsField = Schema.boolean().default(true)
  .description('Do not start browser MCP for delegated subagents (origin: subagent)')
const respectPresetAllowField = Schema.boolean().default(true)
  .description('Do not start browser MCP in presets whose native tool allow-list excludes browser tools (e.g. Chat)')

/** Схема настроек браузерного MCP-провайдера (режимы mode совпадают с BrowserMcpConfig). */
export const BrowserMcpSessionConfig = Schema.union([
  Schema.object({
    mode: Schema.const('launch').required(),
    headless: Schema.boolean().default(true),
    executablePath: Schema.string().pattern(/\S/u),
    toolCallTimeoutMs: Schema.number().min(1),
    toolLoading: toolLoadingField,
    catalogDescriptionMaxLength: catalogDescriptionMaxLengthField,
    excludeSubagents: excludeSubagentsField,
    respectPresetAllow: respectPresetAllowField,
  }),
  Schema.object({
    mode: Schema.const('attach').required(),
    endpoint: Schema.string().pattern(/^https?:\/\/[^\s/]+|^wss?:\/\/[^\s/]+/u).required(),
    toolCallTimeoutMs: Schema.number().min(1),
    toolLoading: toolLoadingField,
    catalogDescriptionMaxLength: catalogDescriptionMaxLengthField,
    excludeSubagents: excludeSubagentsField,
    respectPresetAllow: respectPresetAllowField,
  }),
])

/** Определить дочернего агента по метаданным делегирования сессии (childSessionMeta в dsh-subagent). */
function isSubagent(agent) {
  const header = agent?.session?.header
  return header?.origin === 'subagent' || (typeof header?.delegationDepth === 'number' && header.delegationDepth > 0)
}

/** Найти итоговый белый список allow у строк tool-registry-native (последняя переопределяет предыдущие). */
function findNativeAllow(rows) {
  if (!Array.isArray(rows)) return undefined
  let found
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || row.disabled === true) continue
    if (row.id === 'tool-registry-native' || row.name === '@deepseek-ai/dsh-tool-registry-native') {
      if (row.config !== null && typeof row.config === 'object' && !Array.isArray(row.config) && Array.isArray(row.config.allow)) found = row.config.allow
    }
    if (Array.isArray(row.config)) {
      const nested = findNativeAllow(row.config)
      if (nested !== undefined) found = nested
    }
  }
  return found
}

/** Проверить, запрещает ли белый список инструментов пресета все инструменты этого MCP-сервера. */
function presetDeniesBrowser(ctx, agent, toolPrefix) {
  const presets = ctx.get('agentPresets')
  if (presets === undefined) return false
  let rows
  const generation = presets.generationFor?.(agent.ctx)
  if (generation?.mount?.tree !== undefined) {
    rows = generation.mount.tree.entries().map(entry => ({
      id: entry.options?.id,
      name: entry.options?.name,
      config: entry.options?.config,
      disabled: entry.disabled === true,
    }))
  } else {
    const presetId = presets.composedPreset?.(agent.ctx)
    rows = presets.definitions?.get(presetId)?.config?.plugins
  }
  const allow = findNativeAllow(rows)
  if (allow === undefined) return false
  return !allow.some(name => typeof name === 'string' && name.startsWith(toolPrefix))
}

/** Вернуть инструменты, видимые агенту (при недоступности реестра — пустой список). */
function rootEntries(ctx, agent) {
  try {
    return ctx.tools.getAll(agent)
  } catch (error) {
    if (error instanceof ToolRegistryUnavailableError) return []
    throw error
  }
}

/**
 * Монтировать MCP-провайдер на каждую живую сессию с заданной стратегией загрузки инструментов.
 * В режиме on-demand в списке инструментов виден только load_tools и краткий каталог в системном промпте.
 */
export function mountSessionMcp(ctx, options) {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory === undefined) throw new Error(`${options.name}: browser MCP requires a working-directory provider`)
  let resources
  const clients = new Map()
  const toolPrefix = `mcp__${options.name}__`
  const promptSectionNames = new Set([`mcp:${options.name}`, `mcp:${options.name}:tools`])
  const resourceTools = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])
  let stopping = false
  let refreshingMasks = false
  const refreshBlockedMasks = () => {
    if (stopping || refreshingMasks) return
    refreshingMasks = true
    try {
      for (const [agent, state] of clients) {
        if (state.status !== 'blocked') continue
        const inherited = rootEntries(ctx, agent).filter(tool => tool.name.startsWith(toolPrefix))
        if (inherited.length === 0) continue
        state.mask ??= createScope(ctx, agent)
        state.mask.ctx.tools.restrict({ deny: inherited.map(tool => tool.name) })
      }
    } finally {
      refreshingMasks = false
    }
  }
  ctx.effect(function* () {
    yield ctx.browserUse.register(brandString(options.name))
    resources = new SessionResources(ctx, {
      label: options.name,
      exclusive: options.exclusive,
      async open(agent, signal) {
        const scope = createScope(ctx, agent)
        let cancellation
        const cancel = () => { cancellation = scope.dispose() }
        signal.addEventListener('abort', cancel, { once: true })
        try {
          signal.throwIfAborted()
          // Дочерний агент вызывает только инструменты своего клиента, а не чужой браузер сессии.
          scope.ctx.on('tools/execute', async (exec, next) => {
            if (!exec.name.startsWith(toolPrefix) || exec.agent === agent) return next()
            if (exec.definition === undefined) return next()
            const caller = exec.agent
            const own = caller === undefined ? undefined : clients.get(caller)?.client
            if (own?.registers(exec.definition) === true) return next()
            throw new BrowserSessionError(`${options.name}: browser tool belongs to another Session`, 'BROWSER_FOREIGN_SESSION')
          })
          const host = new McpClient.McpClientHost(scope.ctx.isolate('mcpClientHost'))
          const client = await host.mount(McpClient.Config({
            transport: 'stdio',
            serverName: options.name,
            command: options.command,
            args: options.args,
            ...options.env === undefined ? {} : { env: options.env },
            cwd: await workingDirectory.ensure(agent, signal),
            ...options.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: options.toolCallTimeoutMs },
            ...options.toolLoading === undefined ? {} : { toolLoading: options.toolLoading },
            ...options.catalogDescriptionMaxLength === undefined ? {} : { catalogDescriptionMaxLength: options.catalogDescriptionMaxLength },
            failOnStartupError: true,
            reconnect: { enabled: false },
          })).ready
          signal.throwIfAborted()
          return {
            value: { scope, client },
            close() {
              clients.delete(agent)
              return scope.dispose()
            },
          }
        } catch (error) {
          await (cancellation ?? scope.dispose())
          throw error
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      },
    })
    yield async () => {
      stopping = true
      await resources.dispose()
      clients.clear()
    }
  }, `${options.name}.sessions`)
  ctx.on('agent/created', async ({ agent, signal }) => {
    // Субагентам и пресетам с чужим allow-списком браузерный MCP не поднимаем: экономим процессы и не загрязняем промпт.
    const excluded = (options.excludeSubagents !== false && isSubagent(agent))
      || (options.respectPresetAllow !== false && presetDeniesBrowser(ctx, agent, toolPrefix))
    const state = { status: !excluded && resources.available(agent) ? 'ready' : 'blocked' }
    agent.ctx.effect(() => async () => {
      clients.delete(agent)
      await state.mask?.dispose()
    }, `${options.name}.activation`)
    if (state.status === 'blocked') {
      clients.set(agent, state)
      refreshBlockedMasks()
      return
    }
    state.client = (await resources.get(agent, signal)).client
    clients.set(agent, state)
  }, { prepend: true })
  ctx.on('tools/change', refreshBlockedMasks)
  ctx.on('tools/execute', async (exec, next) => {
    const ownResource = resourceTools.has(exec.name)
      && typeof exec.arguments === 'object' && exec.arguments !== null
      && exec.arguments.server === options.name
    if (!exec.name.startsWith(toolPrefix) && !ownResource) return next()
    const agent = exec.agent
    if (agent === undefined) throw new ToolContextUnavailableError(`${options.name}: browser tools require a calling Agent`)
    if (clients.get(agent)?.status !== 'ready') {
      throw new BrowserSessionError(`${options.name}: browser tools are unavailable in this Session (subagent, restricted preset, or owned by another Session)`, 'BROWSER_FOREIGN_SESSION')
    }
    return resources.run(agent, exec.signal, async (_scope, combined) => {
      const original = exec.signal
      exec.signal = combined
      try {
        return await next()
      } finally {
        exec.signal = original
      }
    })
  })
  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const assembly = await next()
    if (agent === undefined || clients.get(agent)?.status === 'ready') return assembly
    return { ...assembly, sections: assembly.sections.filter(section => !promptSectionNames.has(section.name)) }
  })
}
