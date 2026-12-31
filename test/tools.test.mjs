import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMemoryTools } from '../src/tools.js'

test('registers six devmem tools and refuses all of them in excluded workspaces', async () => {
  const calls = []
  const service = {
    isExcludedCwd: (cwd) => String(cwd).toLowerCase().includes('excluded-workspace'),
    remember: async () => { calls.push('remember'); return { ok: true } },
    recall: async () => { calls.push('recall'); return { ok: true } },
    forget: async () => { calls.push('forget'); return { ok: true } },
    reflect: async () => { calls.push('reflect'); return { ok: true } },
    consolidate: async () => { calls.push('consolidate'); return { ok: true } },
    getStatus: async () => { calls.push('getStatus'); return { ok: true } },
    list: async () => ({ ok: true, items: [] }),
  }
  const definitions = buildMemoryTools(service)
  assert.deepEqual(definitions.map((item) => item.name).sort(), [
    'devmem_evolve',
    'devmem_forget',
    'devmem_recall',
    'devmem_reflect',
    'devmem_remember',
    'devmem_status',
  ])
  for (const definition of definitions) {
    assert.equal(typeof definition.description, 'string')
    assert.equal(typeof definition.execute, 'function')
    assert.ok(definition.parameters && definition.parameters.type === 'object')
    assert.ok(definition.output && definition.output.render)
  }
  const excludedExec = { agent: { session: { id: 's-excluded', header: { cwd: 'C:\\work\\excluded-workspace' } } } }
  for (const definition of definitions) {
    const result = await definition.execute({}, excludedExec)
    assert.equal(result.ok, false, definition.name)
    assert.equal(result.error.code, 'excluded_workspace', definition.name)
  }
  assert.deepEqual(calls, [], 'no service method runs for an excluded workspace')
})

test('normal workspace calls reach the service with session cwd', async () => {
  const calls = []
  const service = {
    isExcludedCwd: () => false,
    remember: async (args, context) => { calls.push({ args, context }); return { ok: true } },
  }
  const remember = buildMemoryTools(service).find((item) => item.name === 'devmem_remember')
  const cwd = 'C:\\work\\alpha'
  const exec = { agent: { session: { id: 's-normal', header: { cwd } } } }
  const result = await remember.execute({ title: 'T', content: 'C', evidence: 'E' }, exec)
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].context.cwd, cwd)
  assert.equal(calls[0].context.sessionId, 's-normal')
  assert.equal(calls[0].context.origin, 'tool')
})
