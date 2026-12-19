import React, { useState, useEffect, useRef } from 'react'
import { TurnView, TurnStatusBar } from '../agent/TurnView'
import { PermissionCard } from '../agent/PermissionCard'
import { QuestionCard } from '../agent/QuestionCard'
import { isTurnRunning } from '../../shared/agentTurnReducer'
import { useAgentStore } from '../agent/agentStore'
import { useEditorStore } from '../store/editorStore'
import { Icons } from '../ui/Icons'
import { useI18n } from '../i18n/translations'
import { PromptTemplate } from '../../shared/agentTypes'
import { BridgeModal } from '../agent/BridgeModal'
import type { BlenderStatus } from '../../shared/blenderTypes'
import { getStorage, setStorage } from '../project/projectIO'

export const AgentPanel: React.FC = () => {
  const { t } = useI18n()
  const {
    status,
    providers,
    selectedProvider,
    selectedModel,
    sessions,
    currentSessionId,
    turns,
    pendingDiffs,
    permissionQueue,
    questionQueue,
    autoApprove,
    mode,
    isGenerating,
    error,
    templates,
    init,
    startAgent,
    stopAgent,
    setModel,
    createSession,
    selectSession,
    deleteSession,
    sendPrompt,
    abortPrompt,
    applyDiff,
    rejectDiff,
    replyPermission,
    replyQuestion,
    delegateQuestion,
    setAutoApprove,
    setMode,
  } = useAgentStore()

  const { projectPath, sceneName, selectedEntityIds, setActiveEditorPanel } = useEditorStore()

  const [inputPrompt, setInputPrompt] = useState('')
  // Reference images: copied to references/ as soon as they are attached; the agent rebuilds them as 3D models
  const [attachments, setAttachments] = useState<{ path: string; previewUrl: string }[]>([])
  const [attachError, setAttachError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const activeModel = providers.flatMap((p) => p.models).find((m) => m.id === selectedModel)
  const visionMissing = attachments.length > 0 && activeModel?.imageInput === false
  const [includeContext, setIncludeContext] = useState(true)
  // "Blender 3D": per project, on only while the user's Blender is detected
  const [blender, setBlender] = useState<BlenderStatus | null>(null)
  const [useBlender, setUseBlenderState] = useState(false)
  const blenderKey = projectPath ? `linden_agent_blender:${projectPath}` : null
  const blenderOn = useBlender && !!blender?.found
  const setUseBlender = (on: boolean) => {
    setUseBlenderState(on)
    if (blenderKey) setStorage(blenderKey, on ? '1' : '0')
  }
  const [showTemplatesModal, setShowTemplatesModal] = useState(false)
  const [showBridgeModal, setShowBridgeModal] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Follow new output only while the user is at the bottom; scrolling up pauses it
  const [stickToBottom, setStickToBottom] = useState(true)

  useEffect(() => {
    init(projectPath || undefined)
  }, [projectPath])

  useEffect(() => {
    setUseBlenderState(blenderKey ? getStorage(blenderKey) === '1' : false)
  }, [blenderKey])

  // Blender status from main; read again when the window regains focus (path set in Bridge settings)
  useEffect(() => {
    const api = window.electronAPI
    if (!api?.blenderStatus) return
    let alive = true
    const refresh = () => {
      api.blenderStatus!()
        .then((s) => alive && setBlender(s))
        .catch(() => alive && setBlender({ found: false, reason: 'Status Blender tidak bisa dibaca' }))
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      window.removeEventListener('focus', refresh)
    }
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom) el.scrollTop = el.scrollHeight
  }, [turns, pendingDiffs, stickToBottom])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    setStickToBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
  }

  const runningTurn = turns.length > 0 && isTurnRunning(turns[turns.length - 1]) ? turns[turns.length - 1] : null

  const attachFiles = async (files: FileList | File[] | null) => {
    const api = window.electronAPI
    if (!files || !api?.agentAttachImage) return
    setAttachError(null)
    if (!projectPath) {
      setAttachError('Buka proyek dulu sebelum melampirkan gambar')
      return
    }
    for (const file of Array.from(files)) {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
        setAttachError(`${file.name || 'File'}: hanya png, jpg atau webp`)
        continue
      }
      try {
        const data = new Uint8Array(await file.arrayBuffer())
        const saved = await api.agentAttachImage({ projectPath, name: file.name || 'tempel', data })
        setAttachments((cur) => (cur.length >= 8 ? cur : [...cur, { path: saved.path, previewUrl: URL.createObjectURL(file) }]))
      } catch (e: any) {
        setAttachError(e?.message || String(e))
      }
    }
  }

  const removeAttachment = (p: string) =>
    setAttachments((cur) => {
      const hit = cur.find((a) => a.path === p)
      if (hit) URL.revokeObjectURL(hit.previewUrl)
      return cur.filter((a) => a.path !== p)
    })

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'))
    if (images.length === 0) return
    e.preventDefault()
    attachFiles(images)
  }

  const handleSend = () => {
    const text = inputPrompt.trim() || (attachments.length ? 'Bangun ulang objek di gambar referensi ini sebagai model 3D.' : '')
    if (!text || isGenerating || visionMissing) return

    const context = includeContext
      ? {
          sceneName,
          selectedEntityIds,
        }
      : undefined

    sendPrompt(text, context, attachments.map((a) => a.path), { useBlender: blenderOn })
    setInputPrompt('')
    for (const a of attachments) URL.revokeObjectURL(a.previewUrl)
    setAttachments([])
    setAttachError(null)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleUseTemplate = (tmpl: PromptTemplate) => {
    setInputPrompt(tmpl.prompt)
    setShowTemplatesModal(false)
  }

  return (
    <div className="flex flex-col h-full min-w-0 bg-[#16213e] text-gray-200 select-none overflow-hidden text-xs">
      {/* Panel Header */}
      <div className="px-3 py-2.5 bg-[#0f3460] border-b border-gray-700/60 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <div className="w-5 h-5 rounded bg-blue-500/20 text-blue-400 flex items-center justify-center font-bold">
            AI
          </div>
          <span className="font-semibold text-white">Linden Agent</span>
          <span
            className={`w-2 h-2 rounded-full ${
              status?.running ? 'bg-emerald-400 animate-pulse' : 'bg-gray-500'
            }`}
            title={status?.running ? `OpenCode aktif di port ${status.port}` : 'OpenCode Offline'}
          />
        </div>

        {/* Mode Toggle */}
        <div className="flex bg-[#1a1a2e] rounded p-0.5 border border-gray-700/60">
          <button
            onClick={() => setMode('plan')}
            className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
              mode === 'plan' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
            }`}
          >
            Plan
          </button>
          <button
            onClick={() => setMode('build')}
            className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
              mode === 'build' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'
            }`}
          >
            Build
          </button>
        </div>
      </div>

      {/* Provider & Session Subheader */}
      <div className="px-3 py-2 bg-[#16213e] border-b border-gray-700/40 flex flex-wrap items-center justify-between gap-2">
        {/* Model Select */}
        <div className="flex items-center space-x-1 flex-1 min-w-[140px]">
          <select
            value={selectedModel}
            onChange={(e) => {
              const modelId = e.target.value
              const prov = providers.find((p) => p.models.some((m) => m.id === modelId))
              if (prov) setModel(prov.id, modelId)
            }}
            className="w-full bg-[#1a1a2e] border border-gray-700/60 rounded px-2 py-1 text-[11px] text-gray-300 focus:outline-none focus:border-blue-500"
          >
            {providers.flatMap((p) =>
              p.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {p.name} / {m.name}
                </option>
              ))
            )}
            {providers.length === 0 && (
              <option value="default">Default AI Model</option>
            )}
          </select>
        </div>

        {/* Sessions Dropdown */}
        <div className="flex items-center space-x-1">
          <select
            value={currentSessionId || ''}
            onChange={(e) => selectSession(e.target.value)}
            className="max-w-[110px] bg-[#1a1a2e] border border-gray-700/60 rounded px-1.5 py-1 text-[11px] text-gray-300 focus:outline-none"
          >
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
            {sessions.length === 0 && <option value="">Sesi Baru</option>}
          </select>
          <button
            onClick={() => createSession('Sesi Baru')}
            className="p-1 bg-white/5 hover:bg-white/10 text-gray-300 rounded border border-gray-700/50"
            title="Buat Sesi Baru"
          >
            <Icons.Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {!status?.running && status?.error && (
        <div className="m-2 p-2.5 bg-red-500/10 border border-red-500/40 rounded-lg text-[11px] text-red-300 flex flex-col gap-2 [overflow-wrap:anywhere]">
          <span>{status.error}</span>
          {projectPath && (
            <button
              onClick={() => startAgent(projectPath)}
              className="self-end px-2 py-1 bg-gray-700 hover:bg-gray-600 text-white rounded"
            >
              Coba lagi
            </button>
          )}
        </div>
      )}

      {/* Permission queue: answer the oldest request first (suppressed in autoApprove mode) */}
      {permissionQueue.length > 0 && !autoApprove && (
        <PermissionCard
          request={permissionQueue[0]}
          position={1}
          total={permissionQueue.length}
          projectPath={projectPath}
          onReply={replyPermission}
        />
      )}

      {/* Question from the agent: always shown, even in auto-approve mode, since only the user can answer it */}
      {questionQueue.length > 0 && (
        <QuestionCard
          request={questionQueue[0]}
          position={1}
          total={questionQueue.length}
          onReply={replyQuestion}
          onDelegate={delegateQuestion}
        />
      )}

      {/* Turn timeline */}
      <div className="flex-1 relative overflow-hidden">
        <div ref={scrollRef} onScroll={handleScroll} className="h-full overflow-y-auto p-3 space-y-4">
          {turns.length === 0 && (
            <div className="h-full flex flex-col items-center justify-center text-center p-4 text-gray-400">
              <div className="w-12 h-12 rounded-2xl bg-blue-500/10 text-blue-400 flex items-center justify-center text-2xl mb-3 border border-blue-500/20">
                ⚡
              </div>
              <h3 className="font-semibold text-sm text-gray-200 mb-1">Prompt-to-Game AI</h3>
              <p className="text-[11px] text-gray-400 max-w-[240px] mb-4">
                Ketik prompt bahasa natural untuk membuat game, entity, komponen, atau script TypeScript.
              </p>
              <button
                onClick={() => setShowTemplatesModal(true)}
                className="px-3 py-1.5 bg-blue-600/30 hover:bg-blue-600/50 text-blue-300 rounded border border-blue-500/40 text-xs flex items-center space-x-1.5"
              >
                <span>✨ Mulai dari Template Game</span>
              </button>
            </div>
          )}

          {turns.map((turn) => (
            <TurnView
              key={turn.id}
              turn={turn}
              diffs={pendingDiffs.filter((d) => d.turnId === turn.id || (!d.turnId && turn === turns[turns.length - 1]))}
              onRejectDiff={rejectDiff}
            />
          ))}

          {error && (
            <div className="p-2 bg-red-500/10 border border-red-500/40 rounded text-[11px] text-red-300 [overflow-wrap:anywhere]">{error}</div>
          )}
        </div>

        {!stickToBottom && (
          <button
            onClick={() => setStickToBottom(true)}
            className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-[11px] shadow-lg"
          >
            ↓ Terbaru
          </button>
        )}
      </div>

      {runningTurn && <TurnStatusBar turn={runningTurn} onStop={abortPrompt} />}

      {/* Context Chips & Controls */}
      <div className="px-3 py-1.5 bg-[#0f3460]/40 border-t border-gray-700/40 flex items-center justify-between">
        <label className="flex items-center space-x-1.5 cursor-pointer text-[11px] text-gray-400 hover:text-gray-200">
          <input
            type="checkbox"
            checked={includeContext}
            onChange={(e) => setIncludeContext(e.target.checked)}
            className="rounded bg-[#1a1a2e] border-gray-600 text-blue-500 focus:ring-0 w-3 h-3"
          />
          <span>Konteks Scene: <strong>{sceneName}</strong></span>
        </label>

        {blender && (
          <div className="flex items-center gap-1.5 ml-3 mr-auto">
            <label
              title={
                blender.found
                  ? `Blender ${blender.version} — agent boleh membuat model 3D & lingkungan (environment) dari prompt atau gambar referensi via Blender MCP`
                  : 'Blender tidak ditemukan — atur path di pengaturan Bridge'
              }
              className={`flex items-center space-x-1.5 text-[11px] ${
                blender.found ? 'cursor-pointer text-gray-400 hover:text-gray-200' : 'cursor-not-allowed text-gray-600'
              }`}
            >
              <input
                type="checkbox"
                checked={blenderOn}
                disabled={!blender.found}
                onChange={(e) => setUseBlender(e.target.checked)}
                className="rounded bg-[#1a1a2e] border-gray-600 text-blue-500 focus:ring-0 w-3 h-3 disabled:opacity-40"
              />
              <span className="flex items-center gap-1">
                Blender 3D
                {blender.found && (
                  <span
                    className={`text-[9px] px-1 py-0.5 rounded font-mono font-medium leading-none ${
                      blender.mcpMode === 'live'
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                        : 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                    }`}
                    title={
                      blender.mcpMode === 'live'
                        ? 'Blender Lab MCP Server aktif di port 9876 (Live GUI)'
                        : 'Blender MCP siap via background daemon'
                    }
                  >
                    {blender.mcpMode === 'live' ? '● Live' : '● MCP'}
                  </span>
                )}
              </span>
            </label>
            {!blender.found && (
              <button onClick={() => setActiveEditorPanel('bridge')} className="text-[10px] text-blue-400 hover:text-blue-300 underline">
                Atur
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowBridgeModal(true)}
            className="flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20"
            title={status?.bridge?.endpoint ?? t('agent.bridge.subtitle')}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${status?.bridge?.running ? 'bg-emerald-400' : 'bg-gray-500'}`} />
            <span>{t('agent.bridge.button')}</span>
          </button>
          <button
            onClick={() => setShowTemplatesModal(true)}
            className="rounded-md px-2 py-1 text-[11px] text-blue-400 transition-colors hover:bg-blue-500/10 hover:text-blue-300"
          >
            Template
          </button>
        </div>
      </div>

      {/* Auto Approve Automation Bar */}
      <div className="px-3 py-1.5 bg-[#0f3460]/20 border-t border-gray-700/30 flex items-center justify-between text-[11px]">
        <label
          className="flex items-center space-x-1.5 cursor-pointer text-gray-300 hover:text-white"
          title="Otomatis menyetujui semua aksi agent (eksekusi tools, skrip, dan modifikasi file) tanpa konfirmasi izin manual (mode otonom)"
        >
          <input
            type="checkbox"
            checked={autoApprove}
            onChange={(e) => setAutoApprove(e.target.checked)}
            className="rounded bg-[#1a1a2e] border-gray-600 text-emerald-500 focus:ring-0 w-3.5 h-3.5 cursor-pointer"
          />
          <span className="flex items-center gap-1.5">
            <span className="font-medium text-emerald-400">Auto Approve</span>
            <span className="text-[10px] text-gray-400">(Jalankan aksi agent otomatis tanpa izin manual)</span>
          </span>
        </label>
        {autoApprove && (
          <span
            className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-mono flex items-center gap-1"
            title="Agent beroperasi dalam mode otonom tanpa meminta izin dialog"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            Autonomous
          </span>
        )}
      </div>

      {/* Input Box */}
      <div className="p-3 bg-[#0f3460]/70 border-t border-gray-700/60">
        <div
          className={`relative flex flex-col bg-[#16213e] border rounded-xl overflow-hidden focus-within:border-blue-500/80 transition-colors ${
            dragOver ? 'border-blue-400' : 'border-gray-700/80'
          }`}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.items).some((i) => i.kind === 'file')) {
              e.preventDefault()
              setDragOver(true)
            }
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragOver(false)
            attachFiles(e.dataTransfer.files)
          }}
        >
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 p-2 border-b border-gray-800/80" data-testid="agent-attachments">
              {attachments.map((a) => (
                <div key={a.path} className="relative group" title={a.path}>
                  <img src={a.previewUrl} alt={a.path} className="w-12 h-12 object-cover rounded border border-gray-700" />
                  <button
                    onClick={() => removeAttachment(a.path)}
                    className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-gray-900 border border-gray-600 text-[10px] leading-none text-gray-300 hover:text-white"
                    title="Hapus lampiran (file di references/ tetap ada)"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          {(attachError || visionMissing) && (
            <div className="px-2.5 py-1.5 text-[10px] text-amber-300 bg-amber-500/10 border-b border-amber-500/20">
              {attachError ?? 'Model ini tidak bisa melihat gambar; pilih model dengan vision untuk rekonstruksi dari gambar.'}
            </div>
          )}
          <textarea
            value={inputPrompt}
            onChange={(e) => setInputPrompt(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={t('agent.prompt_placeholder')}
            rows={2}
            className="w-full bg-transparent p-2.5 text-xs text-white placeholder-gray-500 focus:outline-none resize-none leading-relaxed"
          />

          <div className="flex items-center justify-between px-2.5 py-1.5 bg-[#1a1a2e]/60 border-t border-gray-800/80">
            <div className="flex items-center space-x-2">
              <button
                onClick={() => fileInputRef.current?.click()}
                className="px-1.5 py-0.5 rounded text-[10px] text-gray-300 hover:bg-white/10 border border-gray-700/80"
                title="Lampirkan gambar referensi (juga bisa seret atau tempel) untuk dibangun ulang sebagai model 3D"
              >
                + Gambar
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                className="hidden"
                onChange={(e) => {
                  attachFiles(e.target.files)
                  e.target.value = ''
                }}
              />
              <span className="text-[10px] text-gray-500">Shift+Enter untuk baris baru</span>
            </div>

            {isGenerating ? (
              <button
                onClick={abortPrompt}
                className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white rounded-md text-[11px] font-medium flex items-center space-x-1"
              >
                <span>{t('agent.stop')}</span>
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={(!inputPrompt.trim() && attachments.length === 0) || visionMissing}
                className={`px-3 py-1 rounded-md text-[11px] font-medium flex items-center space-x-1 ${
                  (inputPrompt.trim() || attachments.length > 0) && !visionMissing
                    ? 'bg-blue-600 hover:bg-blue-500 text-white'
                    : 'bg-gray-700 text-gray-400 cursor-not-allowed'
                }`}
              >
                <span>{t('agent.send')}</span>
                <Icons.Play className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {showBridgeModal && <BridgeModal onClose={() => setShowBridgeModal(false)} />}

      {/* Prompt Templates Modal */}
      {showTemplatesModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#16213e] border border-gray-700 rounded-xl shadow-2xl max-w-xl w-full max-h-[80vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 bg-[#0f3460] border-b border-gray-700/60">
              <h3 className="font-semibold text-sm text-white flex items-center space-x-2">
                <span>✨ Template Game Cepat</span>
              </h3>
              <button
                onClick={() => setShowTemplatesModal(false)}
                className="text-gray-400 hover:text-white"
              >
                <Icons.Close className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {templates.map((tmpl) => (
                <div
                  key={tmpl.id}
                  onClick={() => handleUseTemplate(tmpl)}
                  className="p-3 bg-[#1f293d]/80 hover:bg-blue-900/20 border border-gray-700/60 hover:border-blue-500/50 rounded-lg cursor-pointer transition-all flex flex-col gap-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white text-xs">{tmpl.title}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 font-mono">
                      {tmpl.dimension}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-400 leading-normal">{tmpl.description}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
