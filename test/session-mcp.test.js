import test from 'node:test'
import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import { BrowserMcpConfig, validateBrowserMcpConfig } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import * as playwrightProvider from '../provider-playwright.js'
import * as devtoolsProvider from '../provider-devtools.js'
import { BrowserMcpSessionConfig } from '../session-mcp.js'

/** Минимальный реестр инструментов с разделением по scope агента (как в dsh-tools). */
class TestTools extends Service {
  constructor(ctx) {
    super(ctx, 'tools')
    this.entries = []
  }

  register(def) {
    const key = scopeOf(this.ctx)
    this.entries.push({ def, key })
    let disposeSection = () => {}
    const guidance = def.guidance
    if (guidance !== undefined) {
      // Как в dsh-tools: секция guidance общая, текст строится по инструментам с таким именем секции.
      const name = guidance.section ?? `tool:${def.name}`
      const sp = this.ctx.get('systemPrompt')
      disposeSection = sp.section({
        name,
        order: sp.getSectionOrder(guidance.order),
        text: () => {
          const visibleTools = this.entries.filter(e => (e.key === undefined || e.key !== undefined) && e.def.guidance !== undefined && (e.def.guidance.section ?? `tool:${e.def.name}`) === name).map(e => e.def.name)
          return typeof guidance.text === 'string' ? guidance.text : guidance.text(visibleTools)
        },
      })
    }
    return () => {
      const i = this.entries.findIndex(e => e.def === def)
      if (i !== -1) this.entries.splice(i, 1)
      disposeSection()
    }
  }

  getAll(agent) {
    return this.entries.filter(e => e.key === undefined || e.key === agent).map(e => e.def)
  }

  restrict() {
    return () => {}
  }
}

/** Заглушка systemPrompt, собирающая секции guidance для проверки текста каталога. */
class TestSystemPrompt extends Service {
  constructor(ctx) {
    super(ctx, 'systemPrompt')
    this.sections = []
  }

  getSectionOrder() { return 0 }

  section(def) {
    const entry = { def, key: scopeOf(this.ctx) }
    this.sections.push(entry)
    return () => {
      const i = this.sections.indexOf(entry)
      if (i !== -1) this.sections.splice(i, 1)
    }
  }
}

/** Поднять изолированное окружение провайдера с живым MCP-сервером. */
async function startSession(t, provider, extraConfig, setupRoot) {
  const root = new Context()
  await root.plugin(TestTools).await()
  await root.plugin(TestSystemPrompt).await()
  root.provide('browserUse', { register: () => () => {} })
  root.provide('workingDirectory', { ensure: async () => process.cwd() })
  const agents = new Map()
  root.provide('agents', { get: id => agents.get(id) })
  if (setupRoot !== undefined) setupRoot(root, agents)

  const config = provider.Config({ mode: 'launch', headless: true, ...extraConfig })
  const fiber = root.plugin(provider, config)
  await fiber.await()

  const agent = { id: 'agent-1' }
  const agentScope = createScope(root, agent)
  agent.ctx = agentScope.ctx
  agents.set(agent.id, agent)

  t.after(async () => {
    await fiber.dispose()
    await agentScope.dispose()
    await root.close?.()
  })

  await root.serial(agent.ctx, 'agent/created', { agent, signal: AbortSignal.timeout(30000) })
  const spawnAgent = async (extra = {}) => {
    const child = { id: `agent-${agents.size + 1}`, ...extra }
    const scope = createScope(root, child)
    child.ctx = scope.ctx
    agents.set(child.id, child)
    t.after(() => scope.dispose())
    await root.serial(child.ctx, 'agent/created', { agent: child, signal: AbortSignal.timeout(30000) })
    return child
  }
  return { root, agent, agents, spawnAgent, tools: root.get('tools'), systemPrompt: root.get('systemPrompt') }
}

test('схема Config по умолчанию включает on-demand и совпадает с BrowserMcpConfig по полям режима', () => {
  const parsed = playwrightProvider.Config({ mode: 'launch' })
  assert.equal(parsed.toolLoading, 'on-demand')
  assert.equal(parsed.catalogDescriptionMaxLength, 160)
  assert.equal(parsed.headless, true)
  assert.equal(parsed.excludeSubagents, true)
  assert.equal(parsed.respectPresetAllow, true)

  const base = BrowserMcpConfig({ mode: 'launch' })
  for (const key of Object.keys(base)) assert.deepEqual(parsed[key], base[key])

  const eager = playwrightProvider.Config({ mode: 'launch', toolLoading: 'eager', catalogDescriptionMaxLength: 80 })
  assert.equal(eager.toolLoading, 'eager')
  assert.equal(eager.catalogDescriptionMaxLength, 80)
  assert.equal(playwrightProvider.Config({ mode: 'launch', excludeSubagents: false, respectPresetAllow: false }).excludeSubagents, false)
  assert.throws(() => playwrightProvider.Config({ mode: 'launch', toolLoading: 'lazy' }))

  for (const provider of [playwrightProvider, devtoolsProvider]) {
    assert.equal(provider.Config, BrowserMcpSessionConfig)
    assert.deepEqual(provider.inject, ['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory'])
    validateBrowserMcpConfig(provider.Config({ mode: 'attach', endpoint: 'http://127.0.0.1:9222' }))
    assert.throws(() => validateBrowserMcpConfig(provider.Config({ mode: 'attach', endpoint: 'http://bad host' })))
  }
})

test('on-demand с живым Playwright MCP: в tool list только load_tools, после вызова появляются нужные инструменты', { timeout: 90000 }, async t => {
  const { agent, tools, systemPrompt } = await startSession(t, playwrightProvider, {})
  const prefix = 'mcp__playwright-mcp__'
  const visible = tools.getAll(agent).filter(d => d.name.startsWith(prefix))
  assert.deepEqual(visible.map(d => d.name), [`${prefix}load_tools`])

  const section = systemPrompt.sections.find(s => s.def.name === 'mcp:playwright-mcp:tools')
  assert.ok(section, 'секция каталога on-demand должна быть зарегистрирована')
  const catalogText = section.def.text({})
  assert.ok(catalogText.includes('On-demand tools from MCP server playwright-mcp'))
  assert.ok(catalogText.includes(`load it with ${prefix}load_tools`))
  const catalogLines = catalogText.split('\n').filter(l => l.startsWith('- '))
  assert.ok(catalogLines.length >= 20, `ожидается полный каталог, получено строк: ${catalogLines.length}`)

  const loader = visible[0]
  const result = await loader.execute({ tools: ['browser_navigate', 'browser_snapshot'] }, { agent })
  const text = JSON.stringify(result)
  assert.ok(text.includes('mcp__playwright-mcp__browser_navigate') || text.includes('browser_navigate'), `неожиданный ответ load_tools: ${text}`)

  const afterNames = tools.getAll(agent).filter(d => d.name.startsWith(prefix)).map(d => d.name)
  assert.ok(afterNames.includes('mcp__playwright-mcp__browser_navigate'), `browser_navigate не появился: ${afterNames.join(', ')}`)
  assert.ok(afterNames.includes('mcp__playwright-mcp__browser_snapshot'), `browser_snapshot не появился: ${afterNames.join(', ')}`)

  t.diagnostic(`до load_tools инструментов MCP в списке: ${visible.length}, строк каталога: ${catalogLines.length}, длина каталога: ${catalogText.length} симв.`)
  t.diagnostic(`после load_tools инструментов MCP в списке: ${afterNames.length}`)
})

test('режим toolLoading: eager сохраняет прежнее поведение со всеми инструментами сразу', { timeout: 90000 }, async t => {
  const { agent, tools, systemPrompt } = await startSession(t, playwrightProvider, { toolLoading: 'eager' })
  const prefix = 'mcp__playwright-mcp__'
  const visible = tools.getAll(agent).filter(d => d.name.startsWith(prefix))
  assert.ok(visible.length >= 20, `ожидаются все инструменты MCP, получено: ${visible.length}`)
  assert.ok(visible.some(d => d.name === 'mcp__playwright-mcp__browser_navigate'))
  assert.ok(!visible.some(d => d.name === `${prefix}load_tools`))
  assert.ok(!systemPrompt.sections.some(s => s.def.name === 'mcp:playwright-mcp:tools'))
})

test('субагент не поднимает свой MCP и не видит браузерные инструменты родителя', { timeout: 90000 }, async t => {
  const { agent, spawnAgent, tools } = await startSession(t, playwrightProvider, {})
  const prefix = 'mcp__playwright-mcp__'
  const loader = tools.getAll(agent).find(d => d.name === `${prefix}load_tools`)
  await loader.execute({ tools: ['browser_navigate'] }, { agent })
  assert.ok(tools.getAll(agent).some(d => d.name === `${prefix}browser_navigate`))

  const subAgent = await spawnAgent({ session: { header: { origin: 'subagent', delegationDepth: 1, parentSession: 'parent' } } })
  const subTools = tools.getAll(subAgent).filter(d => d.name.startsWith(prefix))
  assert.deepEqual(subTools, [], `у субагента не должно быть браузерных инструментов, получено: ${subTools.map(d => d.name).join(', ')}`)
})

test('пресет с белым списком allow без браузера не получает MCP, а allow с load_tools — получает', { timeout: 90000 }, async t => {
  const chatPlugins = [{ id: 'tool-registry-native', name: '@deepseek-ai/dsh-tool-registry-native', config: { allow: ['web_search', 'web_fetch'] } }]
  const presetAllowStub = plugins => (root) => {
    root.provide('agentPresets', {
      composedPreset: () => 'chat',
      definitions: new Map([['chat', { config: { id: 'chat', plugins } }]]),
    })
  }
  const prefix = 'mcp__playwright-mcp__'

  // 1) Пресет Chat (через fallback definitions): браузерных инструментов в scope нет.
  const chatSession = await startSession(t, playwrightProvider, {}, presetAllowStub(chatPlugins))
  assert.deepEqual(chatSession.tools.getAll(chatSession.agent).filter(d => d.name.startsWith(prefix)), [])

  // 2) Пресет Chat через generationFor().mount.tree.entries(): тоже исключается.
  const chatViaTree = await startSession(t, playwrightProvider, {}, (root) => {
    root.provide('agentPresets', {
      generationFor: () => ({
        mount: { tree: { entries: () => chatPlugins.map(options => ({ options })) } },
      }),
    })
  })
  assert.deepEqual(chatViaTree.tools.getAll(chatViaTree.agent).filter(d => d.name.startsWith(prefix)), [])

  // 3) Белый список явно разрешает load_tools — провайдер запускается.
  const allowed = await startSession(t, playwrightProvider, {}, presetAllowStub([
    { id: 'tool-registry-native', name: '@deepseek-ai/dsh-tool-registry-native', config: { allow: ['web_search', `${prefix}load_tools`] } },
  ]))
  assert.ok(allowed.tools.getAll(allowed.agent).some(d => d.name === `${prefix}load_tools`))
})
