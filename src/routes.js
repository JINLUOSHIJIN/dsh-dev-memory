/**
 * Same-origin HTTP endpoints for the "研发记忆" Web panel. The browser bundle
 * fetches these routes directly; agent tools use the same MemoryService.
 * Mutations are POST + JSON + same-origin and never trust query parameters.
 */

const PREFIX = '/dev-memory/api'
const BODY_LIMIT_BYTES = 256 * 1024

function sendJson(response, status, value) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(value))
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function methodNotAllowed(response, allow) {
  response.writeHead(405, { allow })
  response.end()
}

/** Reject cross-site browser POSTs; allow same-authority web, desktop and direct local clients. */
function isSameOrigin(request) {
  const host = request.headers.host
  if (typeof host !== 'string' || !host) return false
  const origin = request.headers.origin
  if (origin === undefined || origin === '') return true
  try {
    const url = new URL(origin)
    if (url.protocol === 'dsh-app:') return true
    return url.host.toLowerCase() === host.toLowerCase()
  } catch {
    return false
  }
}

function requirePost(request, response) {
  if (request.method !== 'POST') {
    methodNotAllowed(response, 'POST')
    return false
  }
  if (!isSameOrigin(request)) {
    sendJson(response, 403, { ok: false, error: { code: 'untrusted_origin', message: '仅接受同源页面发起的操作。' } })
    return false
  }
  const type = String(request.headers['content-type'] || '').toLowerCase()
  if (!type.startsWith('application/json')) {
    sendJson(response, 415, { ok: false, error: { code: 'unsupported_media_type', message: '请使用 application/json 提交。' } })
    return false
  }
  return true
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > BODY_LIMIT_BYTES) throw new Error('request body too large')
    chunks.push(buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  const value = JSON.parse(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('request body must be a JSON object')
  return value
}

function queryOf(request) {
  try {
    return new URL(request.url || '/', 'http://dev-memory.local').searchParams
  } catch {
    return new URLSearchParams()
  }
}

function numberParam(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/**
 * Mount all routes. Returns nothing; registrations are owned by the webServer
 * injection's effect and disappear with the plugin.
 */
export function registerMemoryRoutes(ctx, service) {
  ctx.inject(['webServer'], (host) => {
    host.effect(() => {
      const routes = []
      const add = (path, method, handler) => {
        routes.push(
          host.webServer.register({
            kind: 'exact',
            path: `${PREFIX}${path}`,
            handler: async (request, response) => {
              try {
                if (method === 'POST') {
                  if (!requirePost(request, response)) return
                  const body = await readJsonBody(request).catch((error) => {
                    sendJson(response, 400, { ok: false, error: { code: 'bad_json', message: errorText(error) } })
                    return Symbol.for('bad-json')
                  })
                  if (body === Symbol.for('bad-json')) return
                  const value = await handler(body, request)
                  sendJson(response, value && value.ok === false ? 400 : 200, value)
                  return
                }
                if (request.method !== 'GET') {
                  methodNotAllowed(response, 'GET')
                  return
                }
                const value = await handler(queryOf(request), request)
                sendJson(response, value && value.ok === false ? 400 : 200, value)
              } catch (error) {
                sendJson(response, 500, { ok: false, error: { code: 'internal_error', message: errorText(error) } })
              }
            },
          }),
        )
      }

      add('/state', 'GET', async (query) => service.getState({ refresh: query.get('refresh') === '1' }))
      add('/list', 'GET', async (query) =>
        service.list({
          q: query.get('q') || '',
          scope: query.get('scope') || 'all',
          kind: query.get('kind') || '',
          tier: query.get('tier') || '',
          status: query.get('status') || 'valid',
          workspace: query.get('workspace') || '',
        }),
      )
      add('/search', 'GET', async (query) =>
        service.search({
          q: query.get('q') || '',
          scope: query.get('scope') || 'all',
          workspace: query.get('workspace') || '',
          limit: numberParam(query.get('limit'), 5),
        }),
      )
      add('/snapshot', 'GET', async (query) => service.getSnapshot({ workspace: query.get('workspace') || '' }))
      add('/remember', 'POST', async (body) =>
        service.remember(body, { origin: 'ui', cwd: body.workspace || body.cwd || '', sessionId: null }),
      )
      add('/forget', 'POST', async (body) =>
        service.forget({
          id: body.id,
          mode: body.mode,
          superseded_by: body.superseded_by,
          reason: body.reason,
        }),
      )
      add('/confirm', 'POST', async (body) => service.forget({ id: body.id, mode: 'confirm' }))
      add('/evolve', 'POST', async (body) => {
        if (body.action === 'status') {
          const status = await service.getStatus({ top: 5, workspace: body.workspace || '' }, {})
          if (!status.ok) return status
          const candidates = (await service.list({ status: 'candidate', scope: 'all' })).items.slice(0, 20)
          return { ...status, candidates }
        }
        if (body.action === 'relearn') {
          const reset = await service.resetAutoLearn()
          if (!reset.ok) return reset
          const learn = await service.consolidate({ force: true }, { cwd: '', sessionId: null })
          return { ...reset, learn }
        }
        if (body.action === 'dream') {
          return service.dream({ workspace: body.workspace || '' }, { cwd: body.workspace || '', sessionId: null })
        }
        return service.consolidate(
          { workspace: body.workspace || '', force: true },
          { cwd: body.workspace || '', sessionId: null },
        )
      })
      add('/reflect', 'POST', async (body) => service.reflect(body, { cwd: body.workspace || '', sessionId: null }))
      add('/archive', 'POST', async (body) => {
        if (body.action === 'backfill') {
          const backfill = await service.archiveOp(
            {
              action: 'backfill',
              limit_per_session: numberParam(body.limit_per_session, 0),
              max_sessions: numberParam(body.max_sessions, 0),
            },
            {},
          )
          if (!backfill.ok || body.learn === false) return backfill
          const learn = await service.consolidate({ force: true }, { cwd: '', sessionId: null })
          return { ...backfill, learn }
        }
        if (body.action === 'purge') {
          return service.archiveOp(
            {
              action: 'purge',
              all: body.all === true,
              session_id: body.session_id || '',
              workspace: body.workspace || '',
              before: body.before || '',
              reason: body.reason || '',
            },
            {},
          )
        }
        return service.archiveOp(body, {})
      })
      return () => {
        for (const dispose of routes.reverse()) {
          try {
            dispose()
          } catch {
            // Continue unmounting the remaining routes.
          }
        }
      }
    }, 'dev-memory: routes')
  })
}

export const DEV_MEMORY_ROUTE_PREFIX = PREFIX
