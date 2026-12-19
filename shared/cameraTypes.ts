/**
 * Camera actor types ("jenis kamera"): reusable templates for camera entities, stored per project
 * in project.linden.json "cameraTypes". Built-ins cover the common Unreal-style camera actors and
 * game presets; users can add their own and AI agents can create/apply the same types.
 *
 * Every new camera is a CineCamera (the engine migrates legacy FOV cameras to it on load), so
 * custom types configure the CineCamera component. The `component` field is kept on the definition
 * so older/project-authored types can still target the legacy `Camera` component explicitly.
 */

export type CameraActorComponent = 'Camera' | 'CineCamera'

export type Vec3Tuple = [number, number, number]

/** Default local transform applied to a newly created camera entity */
export interface CameraTypeTransform {
  position?: Vec3Tuple
  rotation?: Vec3Tuple
  scale?: Vec3Tuple
}

export interface CameraTypeDefinition {
  /** Stable id used by tools and the hierarchy menu; never derived from the display name at runtime */
  id: string
  name: string
  description?: string
  /** Component added to the new entity (CineCamera unless a type explicitly asks for Camera) */
  component: CameraActorComponent
  transform?: CameraTypeTransform
  /** Component property overrides; unknown keys are ignored on load/save */
  settings: Record<string, unknown>
  /** True for the presets shipped with the engine (not stored in project.linden.json) */
  builtin?: boolean
}

export const CAMERA_SETTING_KEYS = [
  'fov',
  'aspect',
  'near',
  'far',
  'isActive',
  'isOrthographic',
  'orthoSize',
] as const

export const CINE_CAMERA_SETTING_KEYS = [
  ...CAMERA_SETTING_KEYS,
  'sensorWidth',
  'sensorHeight',
  'focalLength',
  'minFocalLength',
  'maxFocalLength',
  'fStop',
  'minFStop',
  'maxFStop',
  'focusMethod',
  'focusDistance',
  'focusTarget',
  'focusSmoothing',
  'dofEnabled',
  'bokehMaxBlur',
] as const

const CAMERA_KEY_SET = new Set<string>(CAMERA_SETTING_KEYS)
const CINE_KEY_SET = new Set<string>(CINE_CAMERA_SETTING_KEYS)

/**
 * Built-in camera types. They are ordered the way Unreal lists camera actors first, then common
 * game-camera presets. All use the engine's CineCamera component; the difference is the lens,
 * focus/DOF and default placement.
 */
export const BUILTIN_CAMERA_TYPES: readonly CameraTypeDefinition[] = [
  {
    id: 'camera-standard',
    name: 'Camera',
    description: 'Standard perspective camera. Good default shot for 3D games.',
    component: 'CineCamera',
    builtin: true,
    transform: { position: [0, 2, 8], rotation: [-14, 0, 0] },
    settings: { sensorWidth: 36, sensorHeight: 24, focalLength: 35, fStop: 2.8, near: 0.1, far: 1000 },
  },
  {
    id: 'camera-cine',
    name: 'Cine Camera',
    description: 'Cinematic film camera: 50 mm lens, shallow depth of field, filmback settings.',
    component: 'CineCamera',
    builtin: true,
    transform: { position: [0, 2, 8], rotation: [-14, 0, 0] },
    settings: {
      sensorWidth: 23.76,
      sensorHeight: 13.365,
      focalLength: 50,
      minFocalLength: 12,
      maxFocalLength: 300,
      fStop: 1.4,
      focusMethod: 'manual',
      focusDistance: 10,
      dofEnabled: true,
      bokehMaxBlur: 0.02,
      near: 0.1,
      far: 1000,
    },
  },
  {
    id: 'camera-third-person',
    name: 'Third Person Camera (MMORPG)',
    description:
      'Camera behind and above the player, ready for a third-person orbit/follow script. Use with CharacterMovement.cameraRelative.',
    component: 'CineCamera',
    builtin: true,
    transform: { position: [0, 3, 8], rotation: [-15, 0, 0] },
    settings: { sensorWidth: 36, sensorHeight: 24, focalLength: 35, fStop: 2.8, near: 0.1, far: 1000 },
  },
  {
    id: 'camera-first-person',
    name: 'First Person Camera',
    description: 'Wide-angle camera at the eye; parent it to the player head/body entity.',
    component: 'CineCamera',
    builtin: true,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0] },
    settings: { sensorWidth: 36, sensorHeight: 24, focalLength: 18, fStop: 2.8, near: 0.05, far: 500 },
  },
  {
    id: 'camera-orthographic-2d',
    name: 'Orthographic Camera (2D)',
    description: 'Orthographic camera for 2D games; the size control is the vertical half-height in world units.',
    component: 'CineCamera',
    builtin: true,
    transform: { position: [0, 0, 20], rotation: [0, 0, 0] },
    settings: { isOrthographic: true, orthoSize: 5, near: 0.1, far: 1000, focalLength: 35 },
  },
]

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Accepts [x,y,z] or {x,y,z}; anything else is ignored */
export function toVec3Tuple(value: unknown): Vec3Tuple | undefined {
  if (Array.isArray(value) && value.length === 3 && value.every(finiteNumber)) {
    return [value[0], value[1], value[2]]
  }
  if (isPlainObject(value) && finiteNumber(value.x) && finiteNumber(value.y) && finiteNumber(value.z)) {
    return [value.x, value.y, value.z]
  }
  return undefined
}

const cloneTuple = (value?: Vec3Tuple): Vec3Tuple | undefined => (value ? [value[0], value[1], value[2]] : undefined)

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'camera-type'
}

/**
 * Keeps only real camera properties with primitive values (plus the focus-method enum). Unknown keys
 * and malformed values are dropped so a hand-edited project file cannot break entity creation.
 */
export function normalizeCameraSettings(value: unknown, component: CameraActorComponent = 'CineCamera'): Record<string, unknown> {
  if (!isPlainObject(value)) return {}
  const allowed = component === 'Camera' ? CAMERA_KEY_SET : CINE_KEY_SET
  const settings: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!allowed.has(key) || raw === undefined || raw === null) continue
    if (key === 'focusMethod') {
      if (raw === 'manual' || raw === 'tracking') settings[key] = raw
      continue
    }
    if (typeof raw === 'number') {
      if (Number.isFinite(raw)) settings[key] = raw
    } else if (typeof raw === 'boolean' || typeof raw === 'string') {
      settings[key] = raw
    }
  }
  return settings
}

/** Validates a default transform preset (position/rotation/scale in metres/degrees) */
export function normalizeCameraTransform(value: unknown): CameraTypeTransform | undefined {
  if (!isPlainObject(value)) return undefined
  const transform: CameraTypeTransform = {}
  const position = toVec3Tuple(value.position)
  const rotation = toVec3Tuple(value.rotation)
  const scale = toVec3Tuple(value.scale)
  if (position) transform.position = position
  if (rotation) transform.rotation = rotation
  if (scale) transform.scale = scale
  return Object.keys(transform).length > 0 ? transform : undefined
}

export function cloneCameraType(type: CameraTypeDefinition): CameraTypeDefinition {
  const clone: CameraTypeDefinition = {
    id: type.id,
    name: type.name,
    component: type.component === 'Camera' ? 'Camera' : 'CineCamera',
    settings: { ...type.settings },
    builtin: type.builtin,
  }
  if (type.description) clone.description = type.description
  if (type.transform) {
    clone.transform = {
      position: cloneTuple(type.transform.position),
      rotation: cloneTuple(type.transform.rotation),
      scale: cloneTuple(type.transform.scale),
    }
  }
  return clone
}

/**
 * Normalizes the custom camera types stored in project.linden.json. Invalid entries are dropped,
 * ids/names are deduplicated, and ids are generated from the name when missing.
 */
export function normalizeCameraTypes(value: unknown): CameraTypeDefinition[] {
  if (!Array.isArray(value)) return []
  const types: CameraTypeDefinition[] = []
  const usedIds = new Set(BUILTIN_CAMERA_TYPES.map((type) => type.id))
  const usedNames = new Set<string>()

  for (const raw of value) {
    if (!isPlainObject(raw)) continue
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!name) continue
    const nameKey = name.toLowerCase()
    if (usedNames.has(nameKey)) continue

    const component: CameraActorComponent = raw.component === 'Camera' ? 'Camera' : 'CineCamera'
    let id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (!id) {
      const base = `camera-${slugify(name)}`
      id = base
      let suffix = 2
      while (usedIds.has(id)) id = `${base}-${suffix++}`
    } else if (usedIds.has(id)) {
      // A project file must not shadow a built-in id or repeat a custom one
      continue
    }

    const description = typeof raw.description === 'string' ? raw.description.trim() : ''
    usedIds.add(id)
    usedNames.add(nameKey)
    const type: CameraTypeDefinition = {
      id,
      name,
      component,
      settings: normalizeCameraSettings(raw.settings, component),
      builtin: false,
    }
    if (description) type.description = description
    const transform = normalizeCameraTransform(raw.transform)
    if (transform) type.transform = transform
    types.push(type)
  }
  return types
}

/** Built-ins first, then user/project camera types in their stored order */
export function mergeCameraTypes(custom: unknown): CameraTypeDefinition[] {
  return [...BUILTIN_CAMERA_TYPES.map(cloneCameraType), ...normalizeCameraTypes(custom)]
}

/** Find a camera type by id or case-insensitive display name (agents and menus both use names) */
export function findCameraType(custom: unknown, idOrName: string): CameraTypeDefinition | undefined {
  const query = idOrName.trim()
  if (!query) return undefined
  const lower = query.toLowerCase()
  return mergeCameraTypes(custom).find((type) => type.id === query || type.name.toLowerCase() === lower)
}

/** Settings for a new entity: the type preset merged with per-instance overrides */
export function resolveCameraTypeSettings(
  type: CameraTypeDefinition,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return normalizeCameraSettings({ ...type.settings, ...overrides }, type.component)
}

/** Transform for a new entity: type preset merged with per-instance overrides (empty object = entity defaults) */
export function resolveCameraTypeTransform(
  type: CameraTypeDefinition,
  overrides: CameraTypeTransform = {}
): CameraTypeTransform {
  return normalizeCameraTransform({ ...type.transform, ...overrides }) ?? {}
}

/** Generate an id for a brand-new custom type; the caller still runs normalizeCameraTypes on save */
export function newCameraTypeId(name: string, existing: CameraTypeDefinition[] = []): string {
  const base = `camera-${slugify(name)}`
  const used = new Set([...BUILTIN_CAMERA_TYPES.map((type) => type.id), ...existing.map((type) => type.id)])
  let id = base
  let suffix = 2
  while (used.has(id)) id = `${base}-${suffix++}`
  return id
}
