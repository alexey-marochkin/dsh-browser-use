import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolveChromeExecutable } from '../chrome-path.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

test('манифест не ограничивает версию DSH и не объявляет peerDependencies на пакеты DSH', () => {
  assert.equal(manifest.engines?.dsh, undefined)
  const dshPeers = Object.keys(manifest.peerDependencies ?? {}).filter(k => k === '@deepseek-ai/dsh' || k.startsWith('@deepseek-ai/dsh-'))
  assert.deepEqual(dshPeers, [])
})

test('dsh-scope и dsh-tools не попадают в dependencies, чтобы не создавать вторые копии в node_modules профиля', () => {
  assert.equal(manifest.dependencies['@deepseek-ai/dsh-scope'], undefined)
  assert.equal(manifest.dependencies['@deepseek-ai/dsh-tools'], undefined)
  assert.ok(manifest.files.includes('session-mcp.js'))
})

test('строки cordis.patch.yml ссылаются только на собственные подпути пакета с указанными exports', () => {
  const names = [...patch.matchAll(/^\s+name:\s+'([^']+)'/gm)].map(m => m[1])
  assert.equal(names.length, 6)
  for (const name of names) {
    assert.ok(name === manifest.name || name.startsWith(`${manifest.name}/`), name)
    const subpath = name === manifest.name ? '.' : `./${name.slice(manifest.name.length + 1)}`
    assert.ok(manifest.exports[subpath], subpath)
  }
})

test('пакет пригоден для публичной публикации в npm и каталог, путь Chrome не захардкожен', () => {
  assert.notEqual(manifest.private, true)
  assert.equal(manifest.publishConfig?.access, 'public')
  assert.ok(manifest.files.includes('chrome-path.js'))
  assert.ok(manifest.files.includes('LICENSE'))
  assert.equal(/Program Files|chrome\.exe/iu.test(patch), false)
})

test('resolveChromeExecutable: существующий preferred побеждает, несуществующий путь безопасно отклоняется', () => {
  const self = fileURLToPathOrUrl(import.meta.url)
  assert.equal(resolveChromeExecutable(self), self)
  const found = resolveChromeExecutable('C:\\definitely-missing-chrome\\chrome.exe')
  assert.ok(found === undefined || existsSync(found))
})

function fileURLToPathOrUrl(url) {
  return decodeURIComponent(new URL(url).pathname).replace(/^\/([A-Za-z]:)/u, '$1')
}
