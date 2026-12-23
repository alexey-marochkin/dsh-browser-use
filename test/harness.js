import {apply} from '../tab.js'

// В тестах используем тот же обработчик и объект агента, что и при регистрации Cordis.
export async function harness(t) {
  const owner = {id:'one'}, other = {id:'two'}
  const agents = new Map([[owner.id,owner],[other.id,other]])
  let command, tool, disposeAgent, cleanup
  await apply({
    commands:{register: value => {command = value}}, tools:{register: value => {tool = value}},
    agents, on(name, fn) { if (name==='agent/disposed') disposeAgent = fn },
    effect(fn) { cleanup = fn() }, logger: {warn: console.warn}
  })
  t.after(() => cleanup())
  return {
    command, other, disposeAgent: () => {agents.delete(owner.id); disposeAgent({agent:owner})},
    pair:(code,agent=owner) => command.handler({rawInput:` ${code}`,agent,signal:AbortSignal.timeout(6000)}),
    run:(args,agent=owner) => tool.execute(args,{agent,signal:AbortSignal.timeout(6000)})
  }
}
