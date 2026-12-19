import { spawn, ChildProcess } from 'node:child_process'
import { resolveOpencode, needsShell, type OpencodeResolution } from './opencodeBinary'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { OpenCode, type OpenCodeClient } from '@opencode/client'
import {
  AgentStatus,
  AgentProviderInfo,
  AgentSessionInfo,
  AgentDiffItem,
  AgentPermissionRequest,
  AgentQuestionAnswer,
  AgentQuestionRequest,
  AgentEvent,
  AgentTurn,
  AgentPromptOptions,
} from '../../shared/agentTypes'
import { questionRequestFromForm } from './questionForms'
import type { LindenMcpServer } from './LindenMcpServer'
import { AgentBridgeService } from './AgentBridgeService'
import type { LindenCallContext } from './lindenBridgeTypes'
import { TurnTracker, turnsFromMessages } from './TurnTracker'
import { resolveAppResource } from '../resourcePaths'
import { PROMPT_TEMPLATES } from './promptTemplates'
import { img2threejsEnabled } from './features'
import { syncProjectAgentsMd } from './projectAgentFiles'
import { attachmentNote, resolveAttachments } from './referenceImages'
import { pathToFileURL } from 'node:url'
import { beginBlenderTurn, endBlenderTurn } from './blenderMode'
import { blenderStatusReady, getBlenderStatus, onBlenderStatusChange } from '../bridge/blenderDetect'
import type { ToolPermissionRequest } from './lindenTools'
import { ProcessRegistry } from '../utils/processRegistry'

/** Oldest OpenCode CLI with the v2 HTTP API (/api/*) this host talks to. */
export const OPENCODE_MIN_VERSION = '2.0.0'
const INSTALL_HINT = 'Instal OpenCode terbaru: npm i -g @opencode/cli'
const SERVER_START_TIMEOUT_MS = 20000
const MESSAGE_PAGE_SIZE = 200
/** Startup waits this long for Blender detection before listing the Linden tools */
const BLENDER_DETECT_WAIT_MS = 5000
/**
 * Per-call limit OpenCode applies to Linden tools: covers a user reading a Blender script before
 * allowing it plus the 120 s Blender run (and the longest existing tool, the web build)
 */
const MCP_EXECUTION_TIMEOUT_MS = 15 * 60_000

/** System temp folders the agent may never touch (macOS resolves /tmp to /private/tmp) */
const TEMP_DIRS = [
  ...new Set(
    ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders', os.tmpdir()].map((d) =>
      d.replace(/[\\/]+$/, '')
    )
  ),
]

/**
 * Deny rules for the temp folders: as a path (read, edit, glob, ...) and inside a shell
 * command ("cd /tmp", "> /tmp/x", "--out=/tmp/x", quoted paths).
 */
const TEMP_DENY_RULES = TEMP_DIRS.flatMap((dir) =>
  [dir, `${dir}/*`, `* ${dir}*`, `*=${dir}*`, `*>${dir}*`, `*"${dir}*`, `*'${dir}*`].map((resource) => ({
    action: '*',
    resource,
    effect: 'deny' as const,
  }))
)

/**
 * Permission rules for Linden sessions (last match wins). Linden tools and reads run
 * freely; shell commands, web access and raw file edits need the user's approval.
 * In auto-approve mode, all workspace actions are allowed directly without prompts.
 * The agent works only inside the project folder: system temp folders (/tmp, ...) are
 * denied for every action, and OpenCode's external_directory check (reads, edits, globs,
 * shell workdir outside the session folder) is always denied.
 */
export const SESSION_PERMISSIONS_MANUAL = [
  { action: '*', resource: '*', effect: 'ask' as const },
  { action: 'read', resource: '*', effect: 'allow' as const },
  { action: 'glob', resource: '*', effect: 'allow' as const },
  { action: 'grep', resource: '*', effect: 'allow' as const },
  { action: 'list', resource: '*', effect: 'allow' as const },
  { action: 'read', resource: '*.env', effect: 'ask' as const },
  { action: 'read', resource: '*.env.*', effect: 'ask' as const },
  { action: 'question', resource: '*', effect: 'allow' as const },
  { action: 'mcp', resource: 'linden*', effect: 'allow' as const },
  { action: 'linden*', resource: '*', effect: 'allow' as const },
  { action: 'mcp', resource: 'blender*', effect: 'allow' as const },
  { action: 'blender*', resource: '*', effect: 'allow' as const },
  ...TEMP_DENY_RULES,
  { action: 'external_directory', resource: '*', effect: 'deny' as const },
]

export const SESSION_PERMISSIONS_AUTO = [
  { action: '*', resource: '*', effect: 'allow' as const },
  ...TEMP_DENY_RULES,
  { action: 'external_directory', resource: '*', effect: 'deny' as const },
]

export const SESSION_PERMISSIONS = SESSION_PERMISSIONS_MANUAL

const samePath = (a: string, b: string) => path.resolve(a) === path.resolve(b)

/** Real path (symlinks resolved), or the plain resolved path when it does not exist */
const realPath = (p: string) => {
  try {
    return fs.realpathSync.native(p)
  } catch (_) {
    return path.resolve(p)
  }
}

/**
 * Reason the folder cannot host the agent, or null for a Linden project folder. With a
 * projects root ("Linden Projects"), the folder must also lie inside that root.
 */
export function projectFolderError(projectPath: string, projectsRoot?: string | null): string | null {
  if (!projectPath || !path.isAbsolute(projectPath)) return `Path proyek harus absolut: "${projectPath}"`
  if (!fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) return `Folder proyek tidak ditemukan: ${projectPath}`
  if (projectsRoot && !realPath(projectPath).startsWith(realPath(projectsRoot) + path.sep)) {
    return `Agent hanya berjalan di proyek dalam folder "${projectsRoot}": ${projectPath}`
  }
  if (!fs.existsSync(path.join(projectPath, 'project.linden.json'))) {
    return `Bukan folder proyek Linden (project.linden.json tidak ada): ${projectPath}`
  }
  return null
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d
  }
  return 0
}

export function parseOpencodeVersion(output: string): string | null {
  const m = output.match(/(\d+\.\d+\.\d+)/)
  return m ? m[1] : null
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

/**
 * Hosts a headless OpenCode v2 server (`opencode serve`) for the open project and
 * bridges it to the renderer: Linden tools via a local MCP server, session events via
 * the /api/event stream, and permission prompts via the editor's dialog.
 */
export class AgentHost {
  private static instance: AgentHost | null = null
  private projectPath: string | null = null
  private projectsRoot: string | null = null
  private opencodeProcess: ChildProcess | null = null
  private serverUrl: string | null = null
  private client: OpenCodeClient | null = null
  private mcp: LindenMcpServer | null = null
  private eventAbort: AbortController | null = null
  private version: string | null = null
  private lastError: string | null = null
  private activeSessionId: string | null = null
  private activeModel: string | null = null
  private activeProvider: string | null = null

  private pendingPermissions = new Map<string, AgentPermissionRequest>()
  /** Question forms waiting for an answer; the active turn is blocked until answered */
  private pendingQuestions = new Map<string, AgentQuestionRequest>()
  /** Question forms whose answer is currently being sent to OpenCode */
  private resolvingQuestions = new Set<string>()
  private proposedDiffs = new Map<string, AgentDiffItem>()
  private tracker = new TurnTracker((ev) => this.emitEvent(ev))
  /** Sessions that already got this app version's Linden instructions */
  private instructedSessions = new Set<string>()
  private sendEventToRenderer?: (event: AgentEvent) => void
  /** Permission prompts raised by Linden tools themselves (linden_blender_script) */
  private localPermissions = new Map<string, { req: AgentPermissionRequest; resolve: (allow: boolean) => void }>()
  private autoApprove: boolean = false

  async setAutoApprove(enabled: boolean): Promise<void> {
    this.autoApprove = enabled

    // 1. Update ruleset on the active OpenCode session if running
    if (this.client) {
      const permissions = this.getEffectivePermissions()
      if (this.activeSessionId && this.client.session?.update) {
        await this.client.session.update({ sessionID: this.activeSessionId, permissions }).catch(() => {})
      }
    }

    // 2. Resolve & flush any pending permissions immediately
    if (enabled) {
      for (const [id] of this.localPermissions) {
        this.resolveLocalPermission(id, true)
      }
      for (const [id, req] of this.pendingPermissions) {
        await this.replyPermission(id, true, req.sessionId).catch(() => {})
      }
    }
  }

  getAutoApprove(): boolean {
    return this.autoApprove
  }

  getEffectivePermissions() {
    return this.autoApprove ? SESSION_PERMISSIONS_AUTO : SESSION_PERMISSIONS_MANUAL
  }

  private constructor() {
    // A Blender found (or lost) while the agent runs changes the Linden tool list & Blender MCP
    onBlenderStatusChange(() => {
      if (this.client) {
        if (this.mcp) this.registerMcp().catch((e) => console.warn('[Agent] Gagal memperbarui tool Linden:', e?.message ?? e))
        this.registerBlenderMcp().catch((e) => console.warn('[Agent] Gagal memperbarui server Blender MCP:', e?.message ?? e))
      }
    })
  }

  static getInstance(): AgentHost {
    if (!AgentHost.instance) {
      AgentHost.instance = new AgentHost()
    }
    return AgentHost.instance
  }

  /** Folder the agent's projects must live in ("Linden Projects"); null allows any project */
  setProjectsRoot(root: string | null): void {
    this.projectsRoot = root ? path.resolve(root) : null
  }

  setEventSender(sender: (event: AgentEvent) => void): void {
    this.sendEventToRenderer = sender
  }

  emitEvent(event: AgentEvent): void {
    if (event.type === 'turn_ended') this.endBlenderTurn(event.sessionId)
    this.sendEventToRenderer?.(event)
  }

  /** Blender mode lasts one turn; unanswered Blender script prompts of that turn are refused */
  private endBlenderTurn(sessionId?: string): void {
    endBlenderTurn(sessionId)
    for (const [id, pending] of this.localPermissions) {
      if (sessionId === undefined || pending.req.sessionId === sessionId) this.resolveLocalPermission(id, false)
    }
  }

  private resolveLocalPermission(id: string, allow: boolean): boolean {
    const pending = this.localPermissions.get(id)
    if (!pending) return false
    this.localPermissions.delete(id)
    pending.resolve(allow)
    this.emitEvent({ type: 'permission_resolved', sessionId: pending.req.sessionId, data: { id } })
    return true
  }

  /** Ask the user in the agent panel (PermissionCard) on behalf of a Linden tool */
  requestToolPermission(req: ToolPermissionRequest): Promise<boolean> {
    if (this.autoApprove) return Promise.resolve(true)
    const sessionId = this.activeSessionId
    if (!sessionId) return Promise.resolve(false)
    const request: AgentPermissionRequest = {
      id: `linden-${req.action}-${crypto.randomUUID()}`,
      sessionId,
      action: req.action,
      resources: req.resources,
      message: req.message,
      ...(req.code !== undefined ? { code: req.code } : {}),
      timestamp: Date.now(),
    }
    return new Promise((resolve) => {
      this.localPermissions.set(request.id, { req: request, resolve })
      this.emitEvent({ type: 'permission_requested', sessionId, data: request })
    })
  }

  /** Resolved CLI + PATH for child processes (see opencodeBinary.ts) */
  private opencode: OpencodeResolution | null = null

  /**
   * Check that the opencode CLI can be found (also from a packaged app, whose PATH lacks
   * nvm/Homebrew/npm folders) and is new enough for the v2 API
   */
  async checkInstallation(): Promise<{ installed: boolean; version: string | null; error?: string }> {
    // A previous miss is looked up again: the user may have just installed it ("Coba lagi")
    const resolution = await resolveOpencode({ refresh: !this.opencode?.bin })
    this.opencode = resolution
    if (!resolution.bin) {
      const where =
        resolution.source === 'not-found' && process.env.OPENCODE_BIN
          ? `OPENCODE_BIN menunjuk ke file yang tidak ada (${process.env.OPENCODE_BIN})`
          : `dicari di ${resolution.searched.length} folder, termasuk PATH login shell, Homebrew, nvm, volta, bun dan npm global`
      return {
        installed: false,
        version: null,
        error: `OpenCode CLI tidak ditemukan (${where}). ${INSTALL_HINT}, lalu klik Coba lagi. Lokasi khusus: set OPENCODE_BIN=/path/ke/opencode.`,
      }
    }
    const bin = resolution.bin
    return new Promise((resolve) => {
      const child = spawn(bin, ['--version'], { env: this.childEnv(), shell: needsShell(bin) })
      let out = ''
      let err = ''

      child.stdout?.on('data', (d) => (out += d.toString()))
      child.stderr?.on('data', (d) => (err += d.toString()))

      child.on('close', (code) => {
        if (code !== 0) {
          resolve({ installed: false, version: null, error: err.trim() || `Exit code ${code}` })
          return
        }
        const version = parseOpencodeVersion(out)
        if (!version || compareVersions(version, OPENCODE_MIN_VERSION) < 0) {
          resolve({
            installed: false,
            version,
            error: `OpenCode ${version ?? out.trim()} terlalu lama (minimal ${OPENCODE_MIN_VERSION}). ${INSTALL_HINT}`,
          })
          return
        }
        resolve({ installed: true, version })
      })

      child.on('error', (e) => {
        resolve({ installed: false, version: null, error: `OpenCode CLI di ${bin} tidak bisa dijalankan (${e.message}). ${INSTALL_HINT}` })
      })
    })
  }

  /** Environment for opencode and the commands it runs: the full user PATH, not the GUI one */
  private childEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { ...process.env, ...(this.opencode ? { PATH: this.opencode.envPath } : {}), ...extra }
  }

  /**
   * Start the OpenCode server for the project and connect the Linden MCP tools
   */
  async startServer(projectPath: string): Promise<AgentStatus> {
    if (this.client && this.projectPath === projectPath) {
      return this.getStatus()
    }

    await this.stopServer()
    // The agent only ever runs in the folder of an opened/created Linden project
    const folderError = projectFolderError(projectPath, this.projectsRoot)
    if (folderError) {
      this.projectPath = null
      this.lastError = folderError
      return this.getStatus()
    }
    projectPath = realPath(projectPath)
    this.projectPath = projectPath
    this.lastError = null
    this.initProjectAgentFiles(this.projectPath)

    const check = await this.checkInstallation()
    this.version = check.version
    if (!check.installed) {
      this.lastError = check.error || INSTALL_HINT
      return this.getStatus(false)
    }

    try {
      const port = await freePort()
      const password = crypto.randomBytes(24).toString('hex')
      const url = await this.spawnServer(projectPath, port, password)

      this.serverUrl = url
      this.client = OpenCode.make({
        baseUrl: url,
        headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` },
      })

      // The Agent Bridge owns the MCP server (one per app, shared by OpenCode, DeepSeek
      // Harness and custom agents). OpenCode is just its full-access client.
      await AgentBridgeService.getInstance().start(projectPath)
      this.mcp = AgentBridgeService.getInstance().mcpServer
      if (!this.mcp) throw new Error('Agent Bridge gagal menyiapkan server MCP')
      // The Blender tools are listed only when Blender is found; give the detection a moment
      await Promise.race([blenderStatusReady(), new Promise((r) => setTimeout(r, BLENDER_DETECT_WAIT_MS))])
      await this.registerMcp()
      await this.registerBlenderMcp()

      this.subscribeEvents()
      await this.loadDefaultModel()
    } catch (e: any) {
      this.lastError = e.message
      await this.stopServer()
      return this.getStatus(false)
    }

    const status = this.getStatus()
    this.emitEvent({ type: 'status_changed', data: status })
    return status
  }

  /** (Re-)register the Linden MCP server so OpenCode reads the current tool list */
  private async registerMcp(): Promise<void> {
    const client = this.requireClient()
    const mcp = this.mcp
    if (!mcp) return
    const config = {
      type: 'remote' as const,
      url: mcp.url,
      headers: { Authorization: `Bearer ${mcp.token}` },
      oauth: false as const,
      timeout: { execution: MCP_EXECUTION_TIMEOUT_MS },
    }
    await client.mcp.remove({ server: 'linden', location: this.location() } as any).catch(() => {})
    await client.mcp.add({ server: 'linden', location: this.location(), config })
  }

  /** (Re-)register the Blender MCP server (via proxy to port 9876 or headless daemon) */
  private async registerBlenderMcp(): Promise<void> {
    if (!this.client) return
    const status = getBlenderStatus()
    if (!status.found || !status.path) {
      await this.client.mcp.remove({ server: 'blender', location: this.location() } as any).catch(() => {})
      return
    }
    const config = {
      type: 'local' as const,
      command: [
        'node',
        resolveAppResource('blender-bridge/mcp_proxy.js', 'blender-bridge/mcp_proxy.js'),
        status.path,
      ],
      timeout: { execution: MCP_EXECUTION_TIMEOUT_MS },
    }
    await this.client.mcp.remove({ server: 'blender', location: this.location() } as any).catch(() => {})
    await this.client.mcp.add({ server: 'blender', location: this.location(), config }).catch((e) => {
      console.warn('[Agent] Peringatan saat mendaftarkan server Blender MCP:', e?.message ?? e)
    })
  }

  private spawnServer(projectPath: string, port: number, password: string): Promise<string> {
    return new Promise((resolve, reject) => {
      // Temp files of the server and its shell commands go into the project, not /tmp
      const tmpDir = path.join(projectPath, '.linden/agent/tmp')
      fs.mkdirSync(tmpDir, { recursive: true })
      const bin = this.opencode?.bin ?? 'opencode'
      const proc = spawn(bin, ['serve', '--hostname=127.0.0.1', `--port=${port}`], {
        cwd: projectPath,
        env: this.childEnv({ OPENCODE_SERVER_PASSWORD: password, TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir }),
        shell: needsShell(bin),
        detached: process.platform !== 'win32',
      })
      this.opencodeProcess = proc
      ProcessRegistry.getInstance().registerProcess(proc, 'opencode-serve')

      let output = ''
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(`Timeout menunggu server OpenCode (${SERVER_START_TIMEOUT_MS / 1000}s)`))
      }, SERVER_START_TIMEOUT_MS)

      proc.stdout?.on('data', (chunk) => {
        if (settled) return
        output += chunk.toString()
        const m = output.match(/listening on\s+(https?:\/\/\S+)/i)
        if (m) {
          settled = true
          clearTimeout(timer)
          resolve(m[1].replace(/\/$/, ''))
        }
      })
      proc.stderr?.on('data', (chunk) => {
        output += chunk.toString()
      })
      proc.on('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      })
      proc.on('exit', (code) => {
        if (this.opencodeProcess === proc) {
          this.opencodeProcess = null
          this.client = null
          this.serverUrl = null
          this.emitEvent({ type: 'status_changed', data: this.getStatus() })
        }
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`Server OpenCode berhenti (exit ${code}): ${output.trim().slice(-500)}`))
      })
    })
  }

  /**
   * Stop the OpenCode server and the MCP bridge
   */
  async stopServer(): Promise<void> {
    this.endBlenderTurn()
    this.eventAbort?.abort()
    this.eventAbort = null
    if (this.client && this.activeSessionId) {
      await this.client.session.interrupt({ sessionID: this.activeSessionId }).catch(() => {})
    }
    // The bridge outlives the OpenCode session: external agents keep their endpoint
    this.mcp = null
    this.tracker.dispose()
    this.tracker = new TurnTracker((ev) => this.emitEvent(ev))
    this.instructedSessions.clear()
    this.pendingQuestions.clear()
    this.resolvingQuestions.clear()

    const proc = this.opencodeProcess
    this.opencodeProcess = null
    this.client = null
    this.serverUrl = null
    if (proc) {
      if (proc.pid) {
        ProcessRegistry.getInstance().killProcessTree(proc.pid, 'SIGTERM').catch(() => {})
      } else {
        try {
          proc.kill('SIGTERM')
        } catch (_) {}
      }
      this.emitEvent({ type: 'status_changed', data: this.getStatus() })
    }
  }

  getStatus(installed = true): AgentStatus {
    return {
      installed,
      version: this.version,
      running: Boolean(this.client),
      port: this.serverUrl ? Number(new URL(this.serverUrl).port) : null,
      serverUrl: this.serverUrl,
      activeSessionId: this.activeSessionId,
      activeModel: this.activeModel,
      activeProvider: this.activeProvider,
      autoApprove: this.autoApprove,
      error: this.lastError,
      bridge: AgentBridgeService.getInstance().getStatus(),
    }
  }

  private location() {
    return { directory: this.projectPath! }
  }

  private requireClient(): OpenCodeClient {
    if (!this.client || !this.projectPath) throw new Error('Server OpenCode belum berjalan')
    return this.client
  }

  private async loadDefaultModel(): Promise<void> {
    if (this.activeModel) return
    try {
      const res: any = await this.requireClient().model.default({ location: this.location() })
      const model = res?.data ?? res
      if (model?.id && model?.providerID) {
        this.activeModel = model.id
        this.activeProvider = model.providerID
      }
    } catch (_) {
      // No default model configured; the user picks one in the panel
    }
  }

  /**
   * Models OpenCode can use, grouped by provider. Provider settings (API keys) stay in main.
   */
  async getProviders(): Promise<AgentProviderInfo[]> {
    if (!this.client) return []
    try {
      const res: any = await this.client.model.list({ location: this.location() })
      const byProvider = new Map<string, AgentProviderInfo>()
      for (const m of res?.data ?? []) {
        let provider = byProvider.get(m.providerID)
        if (!provider) {
          provider = { id: m.providerID, name: m.providerID, configured: true, models: [] }
          byProvider.set(m.providerID, provider)
        }
        const input: unknown = m.capabilities?.input
        const imageInput = Array.isArray(input) ? input.includes('image') : undefined
        if (imageInput !== undefined) this.modelImageInput.set(`${m.providerID}/${m.id}`, imageInput)
        provider.models.push({ id: m.id, name: m.name || m.id, providerId: m.providerID, ...(imageInput !== undefined ? { imageInput } : {}) })
      }
      // Put the active (default) provider first so the panel preselects it
      return [...byProvider.values()].sort((a, b) =>
        a.id === this.activeProvider ? -1 : b.id === this.activeProvider ? 1 : 0
      )
    } catch (e: any) {
      console.warn('[Agent] Gagal memuat model dari OpenCode:', e.message)
      return []
    }
  }

  /** Image input of the active model (capabilities.input), null when unknown */
  private modelImageInput = new Map<string, boolean>()

  activeModelSeesImages(): boolean | null {
    if (!this.activeProvider || !this.activeModel) return null
    return this.modelImageInput.get(`${this.activeProvider}/${this.activeModel}`) ?? null
  }

  setModel(providerId: string, modelId: string): void {
    this.activeProvider = providerId
    this.activeModel = modelId
    if (this.client && this.activeSessionId) {
      this.client.session
        .switchModel({ sessionID: this.activeSessionId, model: { id: modelId, providerID: providerId } })
        .catch((e) => console.warn('[Agent] Gagal mengganti model:', e.message))
    }
  }

  private sessionsFile(): string | null {
    return this.projectPath ? path.join(this.projectPath, '.linden/agent/sessions.json') : null
  }

  private readStoredSessions(): AgentSessionInfo[] {
    const file = this.sessionsFile()
    if (!file || !fs.existsSync(file)) return []
    try {
      const stored = JSON.parse(fs.readFileSync(file, 'utf-8'))
      return Array.isArray(stored) ? stored : []
    } catch (_) {
      return []
    }
  }

  private writeStoredSessions(sessions: AgentSessionInfo[]): void {
    const file = this.sessionsFile()
    if (!file) return
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(sessions, null, 2), 'utf-8')
  }

  /**
   * Sessions created from this project (ids in .linden/agent/sessions.json; content lives in OpenCode)
   */
  async listSessions(): Promise<AgentSessionInfo[]> {
    return this.readStoredSessions()
  }

  async createSession(title = 'New Game Session'): Promise<AgentSessionInfo> {
    const client = this.requireClient()
    const info: any = await client.session.create({
      location: this.location(),
      title,
      agent: 'build',
      model: this.activeModel && this.activeProvider ? { id: this.activeModel, providerID: this.activeProvider } : undefined,
      permissions: this.getEffectivePermissions(),
    })

    await this.ensureInstructions(info.id)

    const session: AgentSessionInfo = {
      id: info.id,
      title: info.title || title,
      createdAt: info.time?.created ?? Date.now(),
      updatedAt: info.time?.updated ?? Date.now(),
    }
    this.activeSessionId = session.id
    this.tracker.watch(session.id)
    this.writeStoredSessions([session, ...this.readStoredSessions().filter((s) => s.id !== session.id)])
    return session
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    if (this.activeSessionId === sessionId) this.activeSessionId = null
    await this.client?.session.remove({ sessionID: sessionId }).catch(() => {})
    const sessions = this.readStoredSessions()
    const remaining = sessions.filter((s) => s.id !== sessionId)
    this.writeStoredSessions(remaining)
    return remaining.length !== sessions.length
  }

  /** Report a stored session's events, measuring turn usage from its current totals */
  /**
   * Start reporting a stored session. It must belong to the open project folder; its
   * permission rules are refreshed so sessions made by older versions are confined too.
   * A session listed in this project's sessions.json whose folder differs comes from a
   * project that was moved on disk, so it is moved along; any other session is refused.
   */
  private async watchSession(sessionId: string): Promise<void> {
    const client = this.requireClient()
    const info: any = await client.session.get({ sessionID: sessionId })
    const dir = info?.location?.directory
    if (!dir || !samePath(dir, this.projectPath!)) {
      const ownSession = this.readStoredSessions().some((st) => st.id === sessionId)
      if (!ownSession) {
        throw new Error(`Sesi ${sessionId} berjalan di folder lain (${dir ?? 'tidak diketahui'}), bukan di proyek ${this.projectPath}`)
      }
      await client.session.move({ sessionID: sessionId, directory: this.projectPath! })
    }
    await client.session.update({ sessionID: sessionId, permissions: this.getEffectivePermissions() })
    this.tracker.watch(sessionId, info?.tokens)
    await this.syncPendingQuestions(sessionId)
  }

  /**
   * Turns of a session for the panel: stored history plus the live turn, if one is running
   */
  async getSessionTurns(sessionId: string): Promise<AgentTurn[]> {
    const client = this.requireClient()
    this.activeSessionId = sessionId
    await this.watchSession(sessionId)
    const messages: any[] = []
    let cursor: string | undefined
    // The API caps a page at 200 messages; follow the cursor for longer sessions
    for (let page = 0; page < 20; page++) {
      const res: any = await client.message.list({ sessionID: sessionId, limit: MESSAGE_PAGE_SIZE, order: 'asc', cursor })
      const data = res?.data ?? []
      messages.push(...data)
      cursor = res?.cursor?.next
      if (data.length < MESSAGE_PAGE_SIZE || !cursor) break
    }
    const turns = turnsFromMessages(sessionId, messages)
    const live = this.tracker.snapshot(sessionId)
    if (!live) return turns
    // The live snapshot is more detailed (seq, phases) than stored messages; prefer it
    const i = turns.findIndex((t) => t.id === live.id)
    if (i >= 0) turns[i] = live
    else turns.push(live)
    return turns
  }

  getTurnSnapshot(sessionId: string): AgentTurn | null {
    return this.tracker.snapshot(sessionId)
  }

  /**
   * Send a prompt; the reply streams back through the event subscription
   */
  async submitPrompt(options: AgentPromptOptions): Promise<{ messageId: string }> {
    const client = this.requireClient()
    const sessionId = options.sessionId || this.activeSessionId || (await this.createSession()).id
    this.activeSessionId = sessionId
    if (!this.tracker.isWatched(sessionId)) await this.watchSession(sessionId)
    // A session made before an engine update still carries the old instructions
    await this.ensureInstructions(sessionId)

    await client.session
      .switchAgent({ sessionID: sessionId, agent: options.mode === 'plan' ? 'plan' : 'build' })
      .catch((e) => console.warn('[Agent] Gagal mengganti agent:', e.message))

    let text = options.prompt
    if (options.context && Object.keys(options.context).length > 0) {
      text += `\n\n<editor-context>\n${JSON.stringify(options.context, null, 2)}\n</editor-context>`
    }

    const useBlenderMode = !!(options.useBlender && getBlenderStatus().found)
    const attachments = this.projectPath ? resolveAttachments(this.projectPath, options.attachments) : []
    text += attachmentNote(attachments, useBlenderMode)
    // "Blender 3D" checked: this turn gets the Blender guide and may use the Blender tools
    if (useBlenderMode) {
      text += `\n\n<blender-mode>\n${this.blenderPrompt()}\n</blender-mode>`
      beginBlenderTurn(sessionId)
    } else {
      this.endBlenderTurn()
    }
    // Models that take images get the files themselves; others read the paths (and are warned in the panel)
    const files = this.activeModelSeesImages() === false ? [] : attachments.map((rel) => ({ uri: pathToFileURL(path.join(this.projectPath!, rel)).href, name: path.basename(rel) }))

    let res: any
    try {
      res = await client.session.prompt({ sessionID: sessionId, text, ...(files.length ? { files } : {}) } as any)
    } catch (e) {
      // No turn starts, so no turn_ended would switch Blender mode off
      this.endBlenderTurn(sessionId)
      throw e
    }
    return { messageId: res?.id ?? `msg_${Date.now()}` }
  }

  async abortPrompt(sessionId: string): Promise<boolean> {
    this.endBlenderTurn(sessionId)
    if (!this.client) return false
    try {
      await this.client.session.interrupt({ sessionID: sessionId })
      return true
    } catch (_) {
      return false
    }
  }

  /**
   * Route a diff produced by any Agent Bridge client. OpenCode calls without an
   * explicit session and inherit the active one; external agents send their own
   * `_meta.linden.sessionId` so the change is credited to the right role.
   */
  ingestExternalDiff(diff: AgentDiffItem, ctx?: LindenCallContext): void {
    const sessionId = ctx?.sessionId ?? this.activeSessionId ?? undefined
    if (sessionId) {
      const toolPartId = this.tracker.runningToolPartId(sessionId)
      const turnId = this.tracker.currentTurnId(sessionId)
      if (toolPartId) diff.toolPartId = toolPartId
      if (turnId) diff.turnId = turnId
    }
    if (ctx) {
      diff.clientId = ctx.clientId
      diff.role = ctx.role
      diff.sessionId = ctx.sessionId
    }
    this.proposedDiffs.set(diff.id, diff)
    this.emitEvent({ type: 'diff_proposed', sessionId, data: diff })
  }

  /**
   * Linden tools write immediately; "apply" keeps the change
   */
  async applyDiff(diffId: string): Promise<boolean> {
    const diff = this.proposedDiffs.get(diffId)
    if (!diff) return false
    diff.status = 'applied'
    return true
  }

  /**
   * Revert a change made by a Linden tool to its previous content
   */
  async rejectDiff(diffId: string): Promise<boolean> {
    const diff = this.proposedDiffs.get(diffId)
    if (!diff || !this.projectPath) return false

    try {
      const full = path.resolve(this.projectPath, diff.file)
      if (!full.startsWith(path.resolve(this.projectPath) + path.sep)) return false
      if (diff.action === 'create' || !diff.before) {
        fs.rmSync(full, { force: true })
      } else {
        fs.writeFileSync(full, diff.before, 'utf-8')
      }
      diff.status = 'rejected'
      return true
    } catch (e) {
      return false
    }
  }

  async replyPermission(requestId: string, allow: boolean, sessionId?: string): Promise<void> {
    if (this.resolveLocalPermission(requestId, allow)) return
    const req = this.pendingPermissions.get(requestId)
    const targetSessionId = sessionId || req?.sessionId || this.activeSessionId
    this.resolvePermission(requestId, targetSessionId ?? undefined)
    if (!this.client || !targetSessionId) return
    await this.client.permission
      .reply({ sessionID: targetSessionId, requestID: requestId, decision: allow ? 'always' : 'reject' })
      // Rejecting one call rejects its whole batch, so later requests may already be gone
      .catch((e) => console.warn('[Agent] Balasan izin diabaikan:', e.message))
  }

  private resolvePermission(requestId: string, sessionId?: string): void {
    if (!this.pendingPermissions.delete(requestId)) return
    this.emitEvent({ type: 'permission_resolved', sessionId, data: { id: requestId } })
  }

  /**
   * Answer a question form from the question tool. Answers use the form field keys
   * (q0, q1, ...); OpenCode accepts any string when the field allows custom answers.
   */
  async replyQuestion(requestId: string, answer: AgentQuestionAnswer, sessionId?: string): Promise<void> {
    const req = this.pendingQuestions.get(requestId)
    const targetSessionId = sessionId || req?.sessionId || this.activeSessionId
    if (!this.client || !targetSessionId) {
      this.resolveQuestion(requestId, targetSessionId ?? undefined)
      return
    }
    await this.settleQuestion(targetSessionId, requestId, () =>
      this.client!.session.form.reply({ sessionID: targetSessionId, formID: requestId as any, answer })
    )
  }

  /**
   * Dismiss a question form. With a message OpenCode hands that message to the model
   * (the agent continues on its own); without one the question tool is cancelled.
   */
  async cancelQuestion(requestId: string, sessionId?: string, message?: string): Promise<void> {
    const req = this.pendingQuestions.get(requestId)
    const targetSessionId = sessionId || req?.sessionId || this.activeSessionId
    if (!this.client || !targetSessionId) {
      this.resolveQuestion(requestId, targetSessionId ?? undefined)
      return
    }
    await this.settleQuestion(targetSessionId, requestId, () =>
      this.client!.session.form.cancel({
        sessionID: targetSessionId,
        formID: requestId as any,
        ...(message ? { message } : {}),
      })
    )
  }

  /**
   * Re-emit question forms OpenCode still has pending for a session. Events can be
   * missed across a stream reconnect or renderer reload; without this the turn would
   * stay blocked with no card to answer it.
   */
  private async syncPendingQuestions(sessionId: string): Promise<void> {
    if (!this.client) return
    try {
      const forms = (await this.client.session.form?.list?.({ sessionID: sessionId })) ?? []
      for (const form of forms) {
        const req = questionRequestFromForm(form)
        if (!req || this.resolvingQuestions.has(req.id)) continue
        this.pendingQuestions.set(req.id, req)
        this.emitEvent({ type: 'question_requested', sessionId: req.sessionId, data: req })
      }
    } catch (_) {
      // Older servers may not expose the form API; live form.created events still work
    }
  }

  /**
   * Send a question answer/cancel and only drop the card once OpenCode accepted it.
   * An error for a form that is already settled is not a failure: the event may have
   * been missed, so close the card instead of leaving an unanswerable question open.
   */
  private async settleQuestion(sessionId: string, requestId: string, send: () => Promise<void>): Promise<void> {
    this.resolvingQuestions.add(requestId)
    try {
      try {
        await send()
      } catch (e: any) {
        let detail: any = null
        try {
          detail = await this.client!.session.form?.get?.({ sessionID: sessionId, formID: requestId as any })
        } catch {
          // Form API unavailable; treat as a normal send failure
        }
        if (detail?.state?.status === 'answered' || detail?.state?.status === 'cancelled') {
          this.resolveQuestion(requestId, sessionId)
          return
        }
        throw e
      }
      this.resolveQuestion(requestId, sessionId)
    } finally {
      this.resolvingQuestions.delete(requestId)
    }
  }

  private resolveQuestion(requestId: string, sessionId?: string): void {
    if (!this.pendingQuestions.delete(requestId)) return
    this.emitEvent({ type: 'question_resolved', sessionId, data: { id: requestId } })
  }

  getTemplates() {
    return PROMPT_TEMPLATES
  }

  private subscribeEvents(): void {
    const client = this.requireClient()
    const abort = new AbortController()
    this.eventAbort = abort
    ;(async () => {
      try {
        for await (const ev of client.event.subscribe({ signal: abort.signal })) {
          this.handleEvent(ev as any)
        }
      } catch (e: any) {
        if (!abort.signal.aborted) {
          this.emitEvent({ type: 'error', data: { message: `Stream event OpenCode terputus: ${e.message}` } })
        }
      }
    })()
  }

  /**
   * Route one OpenCode event: turn progress goes through the TurnTracker, permission
   * prompts for watched sessions (and their sub-agents) go to the editor dialog
   */
  handleEvent(ev: { type: string; created?: number; data?: any }): void {
    this.tracker.handle(ev)
    const d = ev.data ?? {}

    // OpenCode v2 raises the question tool as a form (metadata.kind = "question").
    // Questions are never auto-approved: without an answer form the turn stays blocked.
    if (ev.type === 'form.created') {
      const form = d.form
      if (form?.metadata?.kind !== 'question') return
      if (!form.sessionID || !this.tracker.isWatched(form.sessionID)) return
      const req = questionRequestFromForm(form)
      if (!req || this.resolvingQuestions.has(req.id)) return
      this.pendingQuestions.set(req.id, req)
      this.emitEvent({ type: 'question_requested', sessionId: req.sessionId, data: req })
      return
    }
    if (ev.type === 'form.replied' || ev.type === 'form.cancelled') {
      if (!d.sessionID || !this.tracker.isWatched(d.sessionID)) return
      this.resolveQuestion(d.id, d.sessionID)
      return
    }

    // When autoApprove is enabled, reply immediately for all sessions (including child/sub-agent sessions)
    // without requiring user prompt cards or filtering by watched session.
    if (ev.type === 'permission.asked' && this.autoApprove) {
      if (this.client && d.id && d.sessionID) {
        this.client.permission
          .reply({
            sessionID: d.sessionID,
            requestID: d.id,
            decision: 'always',
          })
          .catch((e) => console.warn('[Agent] Auto approve reply gagal:', e.message))
      }
      return
    }

    if (!d.sessionID || !this.tracker.isWatched(d.sessionID)) return

    if (ev.type === 'permission.asked') {
      const files = Array.isArray(d.metadata?.files)
        ? d.metadata.files.map((f: any) => ({ file: String(f.file), status: f.status, additions: f.additions, deletions: f.deletions }))
        : undefined
      const req: AgentPermissionRequest = {
        id: d.id,
        sessionId: d.sessionID,
        action: String(d.action ?? 'unknown'),
        resources: Array.isArray(d.resources) ? d.resources.map(String) : [],
        files,
        message: d.message,
        timestamp: Date.now(),
      }
      this.pendingPermissions.set(req.id, req)
      this.emitEvent({ type: 'permission_requested', sessionId: d.sessionID, data: req })
    } else if (ev.type === 'permission.replied') {
      this.resolvePermission(d.requestID, d.sessionID)
    }
  }

  private blenderPrompt(): string {
    return fs.readFileSync(resolveAppResource('electron/agent/prompts/blender.md', 'agent/prompts/blender.md'), 'utf-8').trim()
  }

  private lindenPrompt(): string {
    const base = fs.readFileSync(resolveAppResource('electron/agent/prompts/linden.md', 'agent/prompts/linden.md'), 'utf-8')
    if (!img2threejsEnabled()) return base
    // Optional third-party skill (electron/agent/features.ts)
    return `${base}\n---\n\n${fs.readFileSync(resolveAppResource('electron/agent/prompts/img2threejs.md', 'agent/prompts/img2threejs.md'), 'utf-8')}`
  }

  /** Put the current Linden instructions on a session (once per session per app run) */
  private async ensureInstructions(sessionId: string): Promise<void> {
    if (this.instructedSessions.has(sessionId)) return
    try {
      await this.requireClient().session.instructions.entry.put({ sessionID: sessionId, key: 'linden', value: this.lindenPrompt() })
      this.instructedSessions.add(sessionId)
    } catch (e: any) {
      console.warn('[Agent] Gagal memasang instruksi Linden:', e?.message ?? e)
    }
  }

  private initProjectAgentFiles(projectPath: string): void {
    try {
      const result = syncProjectAgentsMd(projectPath, this.lindenPrompt())
      if (result === 'updated') console.info('[Agent] AGENTS.md diperbarui ke instruksi Linden terbaru')
      else if (result === 'user-edited') console.info('[Agent] AGENTS.md sudah diedit pengguna; tidak diperbarui otomatis')
    } catch (e: any) {
      console.warn('[Agent] Gagal menyiapkan AGENTS.md:', e?.message ?? e)
    }

    const sessionDir = path.join(projectPath, '.linden/agent')
    fs.mkdirSync(sessionDir, { recursive: true })
  }
}
