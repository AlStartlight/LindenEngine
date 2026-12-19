import React, { useEffect, useMemo, useState } from 'react'
import { useEditorStore } from '../store/editorStore'
import {
  BUILTIN_CAMERA_TYPES,
  newCameraTypeId,
  normalizeCameraTypes,
  type CameraTypeDefinition,
  type CameraTypeTransform,
  type Vec3Tuple,
} from '../../shared/cameraTypes'

interface NumberFieldDef {
  key: string
  label: string
  defaultValue: number
  step?: number
  min?: number
  max?: number
}

const LENS_FIELDS: NumberFieldDef[] = [
  { key: 'sensorWidth', label: 'Sensor Width (mm)', defaultValue: 36, step: 0.01, min: 1, max: 100 },
  { key: 'sensorHeight', label: 'Sensor Height (mm)', defaultValue: 24, step: 0.01, min: 1, max: 100 },
  { key: 'focalLength', label: 'Focal Length (mm)', defaultValue: 35, step: 1, min: 2, max: 2000 },
  { key: 'minFocalLength', label: 'Min Focal Length (mm)', defaultValue: 8, step: 1, min: 2, max: 300 },
  { key: 'maxFocalLength', label: 'Max Focal Length (mm)', defaultValue: 300, step: 1, min: 2, max: 2000 },
  { key: 'fStop', label: 'Aperture (f-stop)', defaultValue: 2.8, step: 0.1, min: 0.5, max: 64 },
  { key: 'minFStop', label: 'Min f-stop', defaultValue: 1.2, step: 0.1, min: 0.5, max: 64 },
  { key: 'maxFStop', label: 'Max f-stop', defaultValue: 22, step: 0.1, min: 0.5, max: 128 },
]

const FOCUS_FIELDS: NumberFieldDef[] = [
  { key: 'focusDistance', label: 'Focus Distance (m)', defaultValue: 10, step: 0.1, min: 0.1, max: 10000 },
  { key: 'focusSmoothing', label: 'Focus Smoothing', defaultValue: 6, step: 1, min: 0, max: 60 },
  { key: 'bokehMaxBlur', label: 'Max Bokeh Blur', defaultValue: 0.01, step: 0.001, min: 0, max: 0.1 },
]

const PROJECTION_FIELDS: NumberFieldDef[] = [
  { key: 'orthoSize', label: 'Ortho Size (half-height)', defaultValue: 5, step: 0.1, min: 0.1, max: 100 },
  { key: 'near', label: 'Near Clip', defaultValue: 0.1, step: 0.01, min: 0.01, max: 10 },
  { key: 'far', label: 'Far Clip', defaultValue: 1000, step: 10, min: 10, max: 10000 },
]

const NUMBER_FIELDS = [...LENS_FIELDS, ...FOCUS_FIELDS, ...PROJECTION_FIELDS]
const ALL_NUMBER_KEYS = new Set(NUMBER_FIELDS.map((field) => field.key))

interface Draft {
  id?: string
  name: string
  description: string
  position: [string, string, string]
  rotation: [string, string, string]
  numbers: Record<string, string>
  focusMethod: 'manual' | 'tracking'
  dofEnabled: boolean
  isOrthographic: boolean
  /** Settings the form does not edit (aspect, focusTarget, isActive, ...) kept as-is */
  extraSettings: Record<string, unknown>
  scale?: Vec3Tuple
}

const parseNumber = (value: string): number | undefined => {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : undefined
}

const parseVec3 = (value: [string, string, string], fallback: Vec3Tuple): Vec3Tuple => {
  const parsed = value.map(parseNumber)
  return parsed.every((n) => n !== undefined) ? (parsed as Vec3Tuple) : fallback
}

function draftFromType(type: CameraTypeDefinition | undefined): Draft {
  if (!type) {
    const numbers: Record<string, string> = {}
    for (const field of NUMBER_FIELDS) numbers[field.key] = String(field.defaultValue)
    return {
      name: '',
      description: '',
      position: ['0', '2', '8'],
      rotation: ['-14', '0', '0'],
      numbers,
      focusMethod: 'manual',
      dofEnabled: false,
      isOrthographic: false,
      extraSettings: {},
    }
  }

  const numbers: Record<string, string> = {}
  for (const field of NUMBER_FIELDS) {
    const value = type.settings[field.key]
    numbers[field.key] = String(typeof value === 'number' ? value : field.defaultValue)
  }
  const extraSettings: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(type.settings)) {
    if (!ALL_NUMBER_KEYS.has(key) && key !== 'focusMethod' && key !== 'dofEnabled' && key !== 'isOrthographic') {
      extraSettings[key] = value
    }
  }
  return {
    id: type.id,
    name: type.name,
    description: type.description ?? '',
    position: (type.transform?.position ?? [0, 0, 0]).map(String) as [string, string, string],
    rotation: (type.transform?.rotation ?? [0, 0, 0]).map(String) as [string, string, string],
    numbers,
    focusMethod: type.settings.focusMethod === 'tracking' ? 'tracking' : 'manual',
    dofEnabled: type.settings.dofEnabled === true,
    isOrthographic: type.settings.isOrthographic === true,
    extraSettings,
    scale: type.transform?.scale,
  }
}

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex flex-col gap-1">
    <span className="text-[10px] uppercase tracking-wide text-gray-400">{label}</span>
    {children}
  </label>
)

const NumberInput: React.FC<{
  value: string
  onChange: (value: string) => void
  step?: number
  min?: number
  max?: number
}> = ({ value, onChange, step, min, max }) => (
  <input
    type="number"
    value={value}
    step={step}
    min={min}
    max={max}
    onChange={(e) => onChange(e.target.value)}
    className="w-full bg-black/40 border border-gray-700 rounded px-2 py-1 text-white text-xs focus:outline-none focus:border-blue-500"
  />
)

export const CameraTypeDialog: React.FC<{ initialMode: 'new' | 'manage'; onClose: () => void }> = ({
  initialMode,
  onClose,
}) => {
  const customTypes = useEditorStore((state) => state.projectSettings.cameraTypes)
  const saveCameraTypes = useEditorStore((state) => state.saveCameraTypes)
  const normalizedCustom = useMemo(() => normalizeCameraTypes(customTypes), [customTypes])

  const [draft, setDraft] = useState<Draft>(() =>
    draftFromType(initialMode === 'manage' ? normalizedCustom[0] : undefined)
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const selectType = (type: CameraTypeDefinition) => {
    setDraft(draftFromType(type))
    setError(null)
  }

  const patchNumber = (key: string, value: string) => {
    setDraft((prev) => ({ ...prev, numbers: { ...prev.numbers, [key]: value } }))
  }

  const setVec = (key: 'position' | 'rotation', index: number, value: string) => {
    setDraft((prev) => {
      const next = [...prev[key]] as [string, string, string]
      next[index] = value
      return { ...prev, [key]: next }
    })
  }

  const save = async () => {
    const name = draft.name.trim()
    if (!name) {
      setError('Name is required.')
      return
    }
    const duplicate = [...BUILTIN_CAMERA_TYPES, ...normalizedCustom].some(
      (type) => type.id !== draft.id && type.name.toLowerCase() === name.toLowerCase()
    )
    if (duplicate) {
      setError(`A camera type named "${name}" already exists.`)
      return
    }

    const settings: Record<string, unknown> = { ...draft.extraSettings }
    for (const field of NUMBER_FIELDS) {
      const value = parseNumber(draft.numbers[field.key] ?? '')
      if (value !== undefined) settings[field.key] = value
      else delete settings[field.key]
    }
    settings.focusMethod = draft.focusMethod
    settings.dofEnabled = draft.dofEnabled
    settings.isOrthographic = draft.isOrthographic

    const transform: CameraTypeTransform = {
      position: parseVec3(draft.position, [0, 0, 0]),
      rotation: parseVec3(draft.rotation, [0, 0, 0]),
    }
    if (draft.scale) transform.scale = draft.scale

    const type: CameraTypeDefinition = {
      id: draft.id ?? newCameraTypeId(name, normalizedCustom),
      name,
      component: 'CineCamera',
      settings,
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
      ...(transform.position || transform.rotation || transform.scale ? { transform } : {}),
    }

    const next = draft.id
      ? normalizedCustom.map((existing) => (existing.id === draft.id ? type : existing))
      : [...normalizedCustom, type]
    setSaving(true)
    const result = await saveCameraTypes(next)
    setSaving(false)
    if (result === 'error') {
      setError('Could not save camera types to project.linden.json.')
      return
    }
    onClose()
  }

  const remove = async () => {
    if (!draft.id) return
    const next = normalizedCustom.filter((type) => type.id !== draft.id)
    setSaving(true)
    const result = await saveCameraTypes(next)
    setSaving(false)
    if (result === 'error') {
      setError('Could not save camera types to project.linden.json.')
      return
    }
    setDraft(draftFromType(next[0]))
    setError(null)
  }

  const inputClass =
    'w-full bg-black/40 border border-gray-700 rounded px-2 py-1 text-white text-xs focus:outline-none focus:border-blue-500'

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-6 select-none">
      <div className="bg-[#16213e] border border-gray-700/80 rounded-xl shadow-2xl w-full max-w-4xl h-[620px] flex flex-col overflow-hidden text-xs text-gray-200">
        <div className="h-9 px-4 bg-[#0f172a] border-b border-gray-700/60 flex items-center justify-between">
          <span className="font-semibold text-gray-100 flex items-center gap-2">🎥 Camera Types</span>
          <button
            onClick={onClose}
            className="w-5 h-5 flex items-center justify-center rounded hover:bg-white/10 text-gray-400 hover:text-white"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 flex overflow-hidden">
          <div className="w-52 border-r border-gray-700/50 bg-[#121b33] p-2 flex flex-col gap-2">
            <button
              onClick={() => {
                setDraft(draftFromType(undefined))
                setError(null)
              }}
              className="w-full text-left px-3 py-2 rounded bg-blue-600/80 hover:bg-blue-600 text-white font-medium"
            >
              + New Camera Type
            </button>
            <div className="text-[10px] uppercase tracking-wide text-gray-500 px-1 pt-1">Custom types</div>
            <div className="flex-1 overflow-y-auto space-y-1">
              {normalizedCustom.length === 0 && (
                <div className="px-1 py-2 text-[11px] leading-relaxed text-gray-500">
                  No custom types yet. Built-in camera types are always available from the Hierarchy Camera menu.
                </div>
              )}
              {normalizedCustom.map((type) => (
                <button
                  key={type.id}
                  onClick={() => selectType(type)}
                  className={`w-full text-left px-2 py-1.5 rounded ${
                    draft.id === type.id ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-white/5'
                  }`}
                >
                  <div className="truncate">{type.name}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Name">
                <input
                  value={draft.name}
                  onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="e.g. Security Camera"
                  className={inputClass}
                />
              </Field>
              <Field label="Description">
                <input
                  value={draft.description}
                  onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
                  placeholder="Where/when to use this camera"
                  className={inputClass}
                />
              </Field>
            </div>

            <div className="text-[11px] text-gray-500">
              All camera types use a CineCamera actor, like Linden's other new cameras. The lens, filmback,
              focus and projection settings below become the defaults when the type is placed.
            </div>

            <section className="space-y-2">
              <div className="text-[11px] font-semibold text-gray-300 border-b border-gray-700/60 pb-1">Default placement</div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Position X / Y / Z (m)">
                  <div className="grid grid-cols-3 gap-1">
                    {draft.position.map((value, index) => (
                      <NumberInput key={`p${index}`} value={value} step={0.1} onChange={(v) => setVec('position', index, v)} />
                    ))}
                  </div>
                </Field>
                <Field label="Rotation X / Y / Z (deg)">
                  <div className="grid grid-cols-3 gap-1">
                    {draft.rotation.map((value, index) => (
                      <NumberInput key={`r${index}`} value={value} step={1} onChange={(v) => setVec('rotation', index, v)} />
                    ))}
                  </div>
                </Field>
              </div>
            </section>

            <section className="space-y-2">
              <div className="text-[11px] font-semibold text-gray-300 border-b border-gray-700/60 pb-1">Lens and filmback</div>
              <div className="grid grid-cols-4 gap-3">
                {LENS_FIELDS.map((field) => (
                  <Field key={field.key} label={field.label}>
                    <NumberInput
                      value={draft.numbers[field.key] ?? ''}
                      step={field.step}
                      min={field.min}
                      max={field.max}
                      onChange={(v) => patchNumber(field.key, v)}
                    />
                  </Field>
                ))}
              </div>
            </section>

            <section className="space-y-2">
              <div className="text-[11px] font-semibold text-gray-300 border-b border-gray-700/60 pb-1">Focus and depth of field</div>
              <div className="grid grid-cols-3 gap-3">
                {FOCUS_FIELDS.map((field) => (
                  <Field key={field.key} label={field.label}>
                    <NumberInput
                      value={draft.numbers[field.key] ?? ''}
                      step={field.step}
                      min={field.min}
                      max={field.max}
                      onChange={(v) => patchNumber(field.key, v)}
                    />
                  </Field>
                ))}
                <Field label="Focus Method">
                  <select
                    value={draft.focusMethod}
                    onChange={(e) => setDraft((prev) => ({ ...prev, focusMethod: e.target.value as 'manual' | 'tracking' }))}
                    className={inputClass}
                  >
                    <option value="manual">Manual</option>
                    <option value="tracking">Tracking</option>
                  </select>
                </Field>
              </div>
              <label className="flex items-center gap-2 text-gray-300">
                <input
                  type="checkbox"
                  checked={draft.dofEnabled}
                  onChange={(e) => setDraft((prev) => ({ ...prev, dofEnabled: e.target.checked }))}
                  className="accent-blue-500"
                />
                Enable depth of field (DOF)
              </label>
            </section>

            <section className="space-y-2">
              <div className="text-[11px] font-semibold text-gray-300 border-b border-gray-700/60 pb-1">Projection and clipping</div>
              <div className="grid grid-cols-3 gap-3">
                {PROJECTION_FIELDS.map((field) => (
                  <Field key={field.key} label={field.label}>
                    <NumberInput
                      value={draft.numbers[field.key] ?? ''}
                      step={field.step}
                      min={field.min}
                      max={field.max}
                      onChange={(v) => patchNumber(field.key, v)}
                    />
                  </Field>
                ))}
              </div>
              <label className="flex items-center gap-2 text-gray-300">
                <input
                  type="checkbox"
                  checked={draft.isOrthographic}
                  onChange={(e) => setDraft((prev) => ({ ...prev, isOrthographic: e.target.checked }))}
                  className="accent-blue-500"
                />
                Orthographic (2D / UI-style projection)
              </label>
            </section>

            {error && <div className="text-red-300 bg-red-950/40 border border-red-800/60 rounded px-3 py-2">{error}</div>}
          </div>
        </div>

        <div className="h-12 px-4 bg-[#0f172a] border-t border-gray-700/60 flex items-center justify-end gap-2">
          {draft.id && (
            <button
              onClick={remove}
              disabled={saving}
              className="px-3 py-1.5 rounded bg-red-600/20 hover:bg-red-600/40 text-red-300 disabled:opacity-50"
            >
              Delete
            </button>
          )}
          <button onClick={onClose} className="px-3 py-1.5 rounded bg-white/5 hover:bg-white/10 text-gray-300">
            Cancel
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Camera Type'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default CameraTypeDialog
