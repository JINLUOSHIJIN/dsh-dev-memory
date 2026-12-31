/**
 * Workspace discovery and lightweight project detection.
 *
 * A session's cwd remains the authority for its scope. This module only adds a
 * small, cacheable profile (package name, scripts, stack hints, git branch)
 * so the injected context can say something useful about that cwd without
 * scanning project files on every model step.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { isExcludedWorkspace, normalizeWorkspacePath, workspaceKey } from './engine.js'

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'backups',
  '.npm-cache',
  '.repair-backups',
  'target',
])

const STACK_DEPS = [
  ['react', 'React'],
  ['next', 'Next'],
  ['vue', 'Vue'],
  ['svelte', 'Svelte'],
  ['vite', 'Vite'],
  ['typescript', 'TS'],
  ['zustand', 'Zustand'],
  ['tailwindcss', 'Tailwind'],
  ['three', 'Three'],
  ['express', 'Express'],
  ['fastify', 'Fastify'],
  ['electron', 'Electron'],
  ['vitest', 'Vitest'],
  ['@playwright/test', 'Playwright'],
]

function uniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim()))]
}

async function readSmallFile(file, maxBytes = 128 * 1024) {
  try {
    const info = await fs.stat(file)
    if (!info.isFile() || info.size > maxBytes) return null
    return await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
}

async function readPackageJson(root) {
  const raw = await readSmallFile(path.join(root, 'package.json'))
  if (!raw) return null
  try {
    const pkg = JSON.parse(raw)
    if (!pkg || typeof pkg !== 'object') return null
    return pkg
  } catch {
    return null
  }
}

async function detectPackageManager(root, pkg) {
  const declared = pkg && typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@')[0] : ''
  if (declared) return declared
  for (const [file, name] of [
    ['pnpm-lock.yaml', 'pnpm'],
    ['pnpm-workspace.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['package-lock.json', 'npm'],
    ['bun.lockb', 'bun'],
    ['bun.lock', 'bun'],
  ]) {
    try {
      await fs.access(path.join(root, file))
      return name
    } catch {
      // keep checking
    }
  }
  return pkg ? 'npm' : ''
}

async function detectGitBranch(root) {
  const head = await readSmallFile(path.join(root, '.git', 'HEAD'), 2048)
  if (!head) return ''
  const trimmed = head.trim()
  const match = /^ref:\s*refs\/heads\/(.+)$/.exec(trimmed)
  if (match) return match[1]
  if (/^[0-9a-f]{7,40}$/i.test(trimmed)) return `detached@${trimmed.slice(0, 8)}`
  return ''
}

async function detectStacks(root, pkg) {
  const stacks = []
  if (pkg) {
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
    for (const [dep, label] of STACK_DEPS) {
      if (deps[dep]) stacks.push(label)
    }
  }
  const markers = [
    ['pyproject.toml', 'Python'],
    ['requirements.txt', 'Python'],
    ['Cargo.toml', 'Rust'],
    ['go.mod', 'Go'],
    ['CSharp.csproj', '.NET'],
  ]
  for (const [file, label] of markers) {
    try {
      await fs.access(path.join(root, file))
      stacks.push(label)
    } catch {
      // absent
    }
  }
  // Python web stacks: check a bounded slice of pyproject/requirements.
  if (stacks.includes('Python')) {
    const text = `${(await readSmallFile(path.join(root, 'pyproject.toml'), 64 * 1024)) || ''}\n${(await readSmallFile(path.join(root, 'requirements.txt'), 64 * 1024)) || ''}`.toLowerCase()
    if (text.includes('fastapi')) stacks.push('FastAPI')
    if (text.includes('pytest')) stacks.push('pytest')
    if (text.includes('sqlalchemy') || text.includes('sqlite')) stacks.push('SQLite')
  }
// Find C# project files one level down (common .NET solution layout).
  try {
    const entries = await fs.readdir(root, { withFileTypes: true })
    for (const entry of entries.slice(0, 40)) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.csproj')) {
        stacks.push('.NET')
        break
      }
    }
  } catch {
    // unreadable
  }
  return uniqueStrings(stacks)
}

async function detectTopDirs(root) {
  try {
    const entries = await fs.readdir(root, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !IGNORED_DIRS.has(entry.name))
      .map((entry) => entry.name)
      .slice(0, 14)
  } catch {
    return []
  }
}

/**
 * Detect a compact profile for one workspace root. Reads only bounded metadata;
 * never reads `.env`, credentials, session logs, or arbitrary source files.
 */
export async function detectWorkspace(rootPath) {
  const root = normalizeWorkspacePath(rootPath)
  if (!root) return null
  if (isExcludedWorkspace(root, [])) return null
  const pkg = await readPackageJson(root)
  const [packageManager, gitBranch, stacks, topDirs] = await Promise.all([
    detectPackageManager(root, pkg),
    detectGitBranch(root),
    detectStacks(root, pkg),
    detectTopDirs(root),
  ])
  return {
    key: workspaceKey(root),
    path: root,
    title: '',
    name: path.basename(root) || root,
    detected: {
      packageName: pkg && typeof pkg.name === 'string' ? pkg.name : '',
      version: pkg && typeof pkg.version === 'string' ? pkg.version : '',
      description: pkg && typeof pkg.description === 'string' ? pkg.description.slice(0, 240) : '',
      packageManager: packageManager || '',
      scripts: pkg && pkg.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts).slice(0, 16) : [],
      stacks,
      gitBranch: gitBranch || '',
      topDirs,
      hasPackageJson: Boolean(pkg),
      hasGit: Boolean(gitBranch),
    },
    detectedAt: new Date().toISOString(),
  }
}

/**
 * Workspace cache. `refreshAll` runs at plugin start and when the UI opens;
 * prompt assembly reads the synchronous cache and never awaits disk I/O.
 */
export class WorkspaceDirectory {
  constructor({ config, getRegistry }) {
    this.config = config
    this.getRegistry = getRegistry
    this.cache = new Map()
    this.known = new Map()
    this.lastRefreshAt = 0
  }

  mixedHintFor(root) {
    if (isExcludedWorkspace(root, this.config.archive.excludeWorkspaces)) {
      return '混合目录，已从对话归档与研发记忆范围中排除。'
    }
    if (path.basename(root).toLowerCase() === 'default-workspace') {
      return '工作台根目录：备份、笔记与配置混杂，不是单一代码仓库；优先记录具体项目与入口。'
    }
    return ''
  }

  titleFor(root, registryEntry) {
    if (registryEntry && typeof registryEntry.title === 'string' && registryEntry.title.trim()) return registryEntry.title.trim()
    if (registryEntry && typeof registryEntry.name === 'string' && registryEntry.name.trim()) return registryEntry.name.trim()
    const cached = this.cache.get(workspaceKey(root))
    if (cached && cached.detected?.packageName) return cached.detected.packageName
    return path.basename(root) || root
  }

  /** Synchronous best-effort lookup used by the per-turn snapshot. */
  getSync(cwd) {
    const root = normalizeWorkspacePath(cwd)
    if (!root) return null
    const key = workspaceKey(root)
    const cached = this.cache.get(key)
    if (cached) return cached
    return {
      key,
      path: root,
      title: this.titleFor(root, this.known.get(key)),
      name: path.basename(root) || root,
      detected: {},
      mixedHint: this.mixedHintFor(root),
      detectedAt: null,
    }
  }

  registryEntries() {
    try {
      const registry = this.getRegistry()
      if (registry && typeof registry.list === 'function') {
        const rows = registry.list()
        if (Array.isArray(rows)) return rows
      }
    } catch {
      // The service may not be mounted in a non-web composition.
    }
    return []
  }

  async refreshAll(extraPaths = [], options = {}) {
    const registry = this.registryEntries()
    const entries = new Map()
    for (const row of registry) {
      if (!row || typeof row.path !== 'string') continue
      const root = normalizeWorkspacePath(row.path)
      if (!root) continue
      entries.set(workspaceKey(root), { root, row })
    }
    for (const extra of extraPaths) {
      const root = normalizeWorkspacePath(extra)
      if (root && !entries.has(workspaceKey(root))) entries.set(workspaceKey(root), { root, row: null })
    }
    const nextKnown = new Map()
    const nextCache = new Map()
    for (const [key, { root, row }] of entries) {
      const registryInfo = row
        ? { title: row.title || row.name || '', name: row.name || '' }
        : this.known.get(key) || null
      nextKnown.set(key, registryInfo)
      const existing = this.cache.get(key)
      if (!options.refresh && existing && existing.detectedAt) {
        nextCache.set(key, {
          ...existing,
          title: this.titleFor(root, registryInfo),
          mixedHint: this.mixedHintFor(root),
        })
        continue
      }
      try {
        const detected = await detectWorkspace(root)
        if (detected) {
          detected.title = this.titleFor(root, registryInfo)
          detected.mixedHint = this.mixedHintFor(root)
          nextCache.set(key, detected)
        }
      } catch {
        // A missing/unreadable directory still remains a valid scope.
      }
    }
    // Keep previously detected workspaces that are not currently registered
    // (e.g. a session cwd recorded in memory, or a temporarily disconnected drive).
    for (const [key, info] of this.cache) {
      if (!nextCache.has(key)) nextCache.set(key, info)
    }
    this.known = nextKnown
    this.cache = nextCache
    this.lastRefreshAt = Date.now()
    return this.listSync()
  }

  async ensure(cwd) {
    const root = normalizeWorkspacePath(cwd)
    if (!root) return null
    const key = workspaceKey(root)
    if (this.cache.has(key)) return this.getSync(root)
    try {
      const detected = await detectWorkspace(root)
      if (detected) {
        detected.title = this.titleFor(root, this.known.get(key))
        detected.mixedHint = this.mixedHintFor(root)
        this.cache.set(key, detected)
        return detected
      }
    } catch {
      // fall through to fallback
    }
    return this.getSync(root)
  }

  listSync() {
    return [...this.cache.values()].map((info) => ({
      ...info,
      title: info.title || this.titleFor(info.path, this.known.get(info.key)),
      mixedHint: info.mixedHint || this.mixedHintFor(info.path),
    }))
  }
}
