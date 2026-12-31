import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { resolveConfig } from '../src/config.js'
import { MemoryStore } from '../src/store.js'
import { ArchiveIndex } from '../src/archive-index.js'
import { WorkspaceDirectory } from '../src/projects.js'
import { MemoryService } from '../src/service.js'
import { registerMemoryRoutes, DEV_MEMORY_ROUTE_PREFIX } from '../src/routes.js'
import { workspaceKey } from '../src/engine.js'

const NOW = Date.parse('2026-12-30T06:00:00.000Z')

async function makeRoutes(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devmem-routes-'))
  const dataDir = path.join(root, 'data')
  const alpha = path.join(root, 'alpha')
  await fs.mkdir(alpha, { recursive: true })
  await fs.writeFile(path.join(alpha, 'package.json'), JSON.stringify({ name: 'alpha-routes', version: '1.0.0', scripts: { test: 'node --test' } }))
  const config = resolveConfig({ dataDir, archive: { excludeWorkspaces: [] }, autoLearn: { debounceMs: 500 } })
  const store = new MemoryStore(dataDir)
  const archiveIndex = new ArchiveIndex(config.archiveIndex)
  const workspaceDirectory = new WorkspaceDirectory({ config, getRegistry: () => undefined })
  const service = new MemoryService({ config, store, archiveIndex, workspaceDirectory, now: () => NOW })
  await service.init()
  await service.ensureWorkspace(alpha)
  const routes = new Map()
  const fakeCtx = {
    inject(_deps, callback) {
      callback({
        webServer: {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        effect(fn) {
          return fn()
        },
      })
    },
  }
  const disposers = registerMemoryRoutes(fakeCtx, service)
  void disposers
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined)
  })
  return { root, alpha, service, store, routes }
}

function makeRequest({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const chunks = body === null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
  return {
    method,
    url,
    headers: { host: '127.0.0.1:3081', origin: 'http://127.0.0.1:3081', ...headers },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function makeResponse() {
  let status = 200
  let headers = {}
  let text = ''
  return {
    writeHead(code, values = {}) {
      status = code
      headers = values
    },
    end(value = '') {
      text = String(value)
    },
    get status() {
      return status
    },
    get headers() {
      return headers
    },
    json() {
      return JSON.parse(text)
    },
  }
}

async function call(routes, routePath, options = {}) {
  const route = routes.get(DEV_MEMORY_ROUTE_PREFIX + routePath)
  assert.ok(route, `route ${routePath} registered`)
  const response = makeResponse()
  await route.handler(makeRequest({ url: DEV_MEMORY_ROUTE_PREFIX + routePath + (options.query || ''), ...options }), response)
  return response
}

const originHeaders = { 'content-type': 'application/json', origin: 'http://127.0.0.1:3081', host: '127.0.0.1:3081' }

test('HTTP routes: state/list/search/snapshot/remember/forget/confirm/evolve work through mock req/res', async (t) => {
  const { alpha, service, store, routes } = await makeRoutes(t)

  let res = await call(routes, '/state')
  assert.equal(res.status, 200)
  let data = res.json()
  assert.equal(data.ok, true)
  assert.ok(Array.isArray(data.workspaces))
  assert.equal(data.counts.valid, 0)

  res = await call(routes, '/remember', {
    method: 'POST',
    headers: originHeaders,
    body: {
      title: 'Alpha 端口约定',
      content: 'Alpha 使用 5173；Beta 使用 5174。',
      kind: 'fact',
      scope: 'workspace',
      workspace: alpha,
      tags: ['端口'],
      evidence: 'alpha/package.json 与启动脚本',
    },
  })
  assert.equal(res.status, 200)
  data = res.json()
  assert.equal(data.ok, true)
  const savedId = data.id
  assert.ok(savedId)

  res = await call(routes, '/list', { query: '?status=valid&scope=workspace' })
  data = res.json()
  assert.equal(data.ok, true)
  assert.equal(data.items.length, 1)
  assert.equal(data.items[0].id, savedId)

  res = await call(routes, '/snapshot', { query: '?workspace=' + encodeURIComponent(alpha) })
  data = res.json()
  assert.equal(data.ok, true)
  assert.match(data.text, /Alpha 端口约定/)
  assert.match(data.text, /alpha-routes@1\.0\.0/)

  res = await call(routes, '/search', { query: '?q=' + encodeURIComponent('Alpha 端口 5173') + '&scope=all' })
  data = res.json()
  assert.equal(data.ok, true)
  assert.equal(data.status, 'matched')
  assert.ok(data.items.some((item) => item.source === 'card' && item.id === savedId))

  res = await call(routes, '/forget', { method: 'POST', headers: originHeaders, body: { id: savedId, mode: 'pin' } })
  data = res.json()
  assert.equal(data.ok, true)
  assert.equal(data.status, 'pinned')
  assert.equal(store.get(savedId).pinned, true)

  res = await call(routes, '/remember', {
    method: 'POST',
    headers: originHeaders,
    body: { title: '没有来源', content: '不应保存', kind: 'note', scope: 'global' },
  })
  assert.equal(res.status, 400)
  data = res.json()
  assert.equal(data.error.code, 'missing_evidence')

  res = await call(routes, '/forget', { method: 'POST', headers: originHeaders, body: { id: savedId, mode: 'delete' } })
  assert.equal(res.json().ok, true)
  assert.equal(store.get(savedId), undefined)
})

test('HTTP routes: rejects foreign origins, wrong methods and invalid JSON', async (t) => {
  const { routes } = await makeRoutes(t)

  let res = await call(routes, '/remember', {
    method: 'POST',
    headers: { ...originHeaders, origin: 'https://evil.example' },
    body: { title: 'x', content: 'y', evidence: 'z' },
  })
  assert.equal(res.status, 403)
  assert.equal(res.json().error.code, 'untrusted_origin')

  res = await call(routes, '/remember', {
    method: 'POST',
    headers: { ...originHeaders, 'content-type': 'text/plain' },
    body: 'hello',
  })
  assert.equal(res.status, 415)

  res = await call(routes, '/remember', { method: 'GET' })
  assert.equal(res.status, 405)
  assert.equal(res.headers.allow, 'POST')

  res = await call(routes, '/state', { method: 'POST', headers: originHeaders, body: {} })
  assert.equal(res.status, 405)

  res = await call(routes, '/remember', { method: 'POST', headers: originHeaders, body: '{bad json' })
  assert.equal(res.status, 400)
  assert.equal(res.json().error.code, 'bad_json')

  res = await call(routes, '/remember', { method: 'POST', headers: originHeaders, body: [1, 2] })
  assert.equal(res.status, 400)
})

test('HTTP routes: evolve, candidates and confirm work through API', async (t) => {
  const { alpha, routes, store } = await makeRoutes(t)
  const key = workspaceKey(alpha)
  await store.archiveTurn({
    kind: 'turn', session_id: 's-api-1', seq: 1, at: '2026-12-29T08:00:00.000Z', speaker: 'user',
    text: '我们决定 Alpha 统一改用 pnpm，避免混用包管理器。', cwd: alpha, workspace_key: key, redacted: false,
  })
  await store.archiveTurn({
    kind: 'turn', session_id: 's-api-1', seq: 2, at: '2026-12-29T08:01:00.000Z', speaker: 'user',
    text: '以后记住：回答技术问题时用简短中文概述。', cwd: alpha, workspace_key: key, redacted: false,
  })
  await store.archiveTurn({
    kind: 'turn', session_id: 's-api-1', seq: 3, at: '2026-12-29T08:02:00.000Z', speaker: 'assistant',
    text: '可能这样做可以优化构建速度，也可能只是猜测。', cwd: alpha, workspace_key: key, redacted: false,
  })

  let res = await call(routes, '/evolve', { method: 'POST', headers: originHeaders, body: { action: 'run' } })
  let data = res.json()
  assert.equal(res.status, 200)
  assert.equal(data.ok, true)
  assert.ok(data.created >= 2)
  assert.ok(data.rings.length >= 1)

  // Status action returns candidate list shape (empty here; hedged statements without a strong cue are ignored).
  res = await call(routes, '/evolve', { method: 'POST', headers: originHeaders, body: { action: 'status' } })
  data = res.json()
  assert.equal(data.ok, true)
  assert.ok(Array.isArray(data.candidates))

  // Seed a hedged candidate through the service and confirm it through the route.
  const added = await storeArchiveAndRemember(store, alpha)
  res = await call(routes, '/confirm', { method: 'POST', headers: originHeaders, body: { id: added } })
  data = res.json()
  assert.equal(data.ok, true)
  assert.equal(data.status, 'confirmed')
  assert.equal(store.get(added).status, 'valid')
  assert.equal(store.get(added).confidence, 'confirmed')

  // A second, never-confirmed candidate must be removed by relearn; confirmed
  // auto memories are kept per the relearn contract.
  const unconfirmed = await storeArchiveAndRemember(store, alpha, 'dm-candidate-unconfirmed')
  res = await call(routes, '/evolve', { method: 'POST', headers: originHeaders, body: { action: 'relearn' } })
  data = res.json()
  assert.equal(data.ok, true)
  assert.ok(data.removed >= 1)
  assert.ok(data.learn && data.learn.ok)
  assert.ok(store.get(added), 'confirmed auto memory survives relearn')
  assert.equal(store.get(added).confidence, 'confirmed')
  assert.equal(store.get(unconfirmed), undefined, 'unconfirmed auto candidate is removed')
})

async function storeArchiveAndRemember(store, alpha, id = 'dm-candidate-route-test') {
  // Use the service through a route-created record with _candidate-like semantics:
  // create a candidate directly in the store, mirroring auto-learn's hedged output.
  const record = {
    id,
    title: '可能相关的优化猜测',
    content: '可能优化缓存能加快构建，仍需验证。',
    kind: 'note',
    scope: 'workspace',
    workspace: alpha,
    workspaceKey: workspaceKey(alpha),
    tags: [],
    paths: [],
    evidence: '自动学习候选',
    confidence: 'inferred',
    origin: 'auto',
    pinned: false,
    recallOnly: false,
    status: 'candidate',
    tier: 'cold',
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    lastUsedAt: null,
    useCount: 0,
    supportCount: 1,
    strength: 0.35,
  }
  await store.put(record)
  return record.id
}
