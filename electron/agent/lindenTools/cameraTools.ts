import fs from 'node:fs'
import path from 'node:path'
import type { ToolDefinition } from './index'
import {
  BUILTIN_CAMERA_TYPES,
  findCameraType,
  mergeCameraTypes,
  newCameraTypeId,
  normalizeCameraSettings,
  normalizeCameraTransform,
  normalizeCameraTypes,
  resolveCameraTypeSettings,
  resolveCameraTypeTransform,
  toVec3Tuple,
  type CameraActorComponent,
  type CameraTypeDefinition,
  type CameraTypeTransform,
} from '../../../shared/cameraTypes'

/**
 * Camera actor types for AI agents: list the built-ins/custom types, add a camera to a scene and
 * save/delete project camera types. The same project.linden.json "cameraTypes" drive the editor's
 * Hierarchy > Camera menu, so a type the agent creates is immediately available to the user.
 */

function safeProjectPath(projectPath: string, relativePath: string): string {
  const resolvedBase = path.resolve(projectPath)
  const full = path.resolve(projectPath, relativePath)
  if (full !== resolvedBase && !full.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Akses di luar folder proyek ditolak: ${relativePath}`)
  }
  return full
}

function readCustomTypes(projectPath: string): CameraTypeDefinition[] {
  const configPath = path.join(projectPath, 'project.linden.json')
  if (!fs.existsSync(configPath)) return []
  try {
    return normalizeCameraTypes(JSON.parse(fs.readFileSync(configPath, 'utf-8')).cameraTypes)
  } catch {
    return []
  }
}

function saveCustomTypes(
  projectPath: string,
  types: CameraTypeDefinition[],
  description: string,
  options?: { onDiff?: (diff: any) => void }
): CameraTypeDefinition[] {
  const configPath = path.join(projectPath, 'project.linden.json')
  if (!fs.existsSync(configPath)) throw new Error('project.linden.json tidak ditemukan')
  const before = fs.readFileSync(configPath, 'utf-8')
  let config: any
  try {
    config = JSON.parse(before)
  } catch (err: any) {
    throw new Error(`project.linden.json bukan JSON valid: ${err.message}`)
  }
  const normalized = normalizeCameraTypes(types)
  config.cameraTypes = normalized
  const after = JSON.stringify(config, null, 2)
  fs.writeFileSync(configPath, after, 'utf-8')
  options?.onDiff?.({
    id: `diff_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    file: 'project.linden.json',
    kind: 'config',
    action: 'modify',
    description,
    before,
    after,
    status: 'applied',
  })
  return normalized
}

function uniqueName(entities: any[], base: string): string {
  const name = base.trim() || 'Camera'
  const names = new Set(entities.map((entity) => entity?.name))
  if (!names.has(name)) return name
  let index = 2
  while (names.has(`${name} ${index}`)) index++
  return `${name} ${index}`
}

function sceneHasActiveCamera(entities: any[]): boolean {
  return entities.some((entity) =>
    (entity?.components ?? []).some(
      (component: any) =>
        (component?.type === 'Camera' || component?.type === 'CineCamera') && component?.data?.isActive !== false
    )
  )
}

/** Optional overrides: only keys that are present replace the type preset */
function transformOverrides(args: any): CameraTypeTransform {
  const overrides: CameraTypeTransform = {}
  const position = toVec3Tuple(args.position)
  const rotation = toVec3Tuple(args.rotation)
  const scale = toVec3Tuple(args.scale)
  if (position) overrides.position = position
  if (rotation) overrides.rotation = rotation
  if (scale) overrides.scale = scale
  return overrides
}

export const CAMERA_TOOLS: Record<string, ToolDefinition> = {
  linden_camera_types: {
    name: 'linden_camera_types',
    description:
      'Daftar jenis kamera yang tersedia untuk proyek ini: jenis bawaan Linden (Camera, Cine Camera, Third Person ' +
      'Camera (MMORPG), First Person Camera, Orthographic Camera (2D)) ditambah jenis kamera buatan user yang ' +
      'tersimpan di project.linden.json. Pakai nama/id dari daftar ini untuk linden_camera_add.',
    parameters: {
      type: 'object',
      properties: {},
    },
    async execute(projectPath: string) {
      try {
        const custom = readCustomTypes(projectPath)
        const types = mergeCameraTypes(custom)
        return {
          success: true,
          data: {
            types: types.map((type) => ({
              id: type.id,
              name: type.name,
              description: type.description,
              component: type.component,
              transform: type.transform,
              settings: type.settings,
              builtin: Boolean(type.builtin),
            })),
            builtinCount: BUILTIN_CAMERA_TYPES.length,
            customCount: custom.length,
          },
        }
      } catch (err: any) {
        return { success: false, error: err.message }
      }
    },
  },

  linden_camera_add: {
    name: 'linden_camera_add',
    description:
      'Menambahkan satu entity kamera ke scene tanpa menimpa entity lain. Pilih jenis kamera lewat "type" (nama/id ' +
      'dari linden_camera_types): "Third Person Camera (MMORPG)" untuk game 3D/MMORPG, "Orthographic Camera (2D)" ' +
      'untuk game 2D, "First Person Camera" untuk FPS, atau "Camera"/"Cine Camera" untuk shot umum. Kamera baru ' +
      'otomatis nonaktif bila scene sudah memiliki kamera aktif; aktifkan lewat settings.isActive: true. Transform ' +
      'dan settings bisa di-override per instance.',
    parameters: {
      type: 'object',
      properties: {
        scenePath: { type: 'string', description: 'Path scene, default scenes/Main.lscene.' },
        type: {
          type: 'string',
          description: 'Nama atau id jenis kamera dari linden_camera_types. Default "Cine Camera".',
        },
        name: { type: 'string', description: 'Nama entity kamera. Default nama jenis kamera.' },
        parentId: { type: ['string', 'null'], description: 'Entity induk (mis. player/head untuk first person).' },
        position: {
          type: 'array',
          items: { type: 'number' },
          description: 'Override posisi lokal [x,y,z] dalam meter.',
        },
        rotation: {
          type: 'array',
          items: { type: 'number' },
          description: 'Override rotasi lokal [pitch,yaw,roll] dalam derajat.',
        },
        scale: { type: 'array', items: { type: 'number' }, description: 'Override skala [x,y,z].' },
        settings: {
          type: 'object',
          description:
            'Override properti kamera per instance, mis. { "focalLength": 24, "fStop": 2.8, "isActive": true, ' +
            '"isOrthographic": true, "orthoSize": 8 }.',
        },
      },
    },
    async execute(projectPath: string, args: any, options?: any) {
      try {
        const sceneRel = args.scenePath || 'scenes/Main.lscene'
        const fullPath = safeProjectPath(projectPath, sceneRel)
        if (!fs.existsSync(fullPath)) return { success: false, error: `Scene ${sceneRel} tidak ditemukan` }
        const before = fs.readFileSync(fullPath, 'utf-8')
        let scene: any
        try {
          scene = JSON.parse(before)
        } catch (err: any) {
          return { success: false, error: `Scene ${sceneRel} bukan JSON valid: ${err.message}` }
        }
        const entities: any[] = Array.isArray(scene.entities) ? scene.entities : []
        scene.entities = entities

        const custom = readCustomTypes(projectPath)
        const typeName = typeof args.type === 'string' && args.type.trim() ? args.type : 'Cine Camera'
        const type = findCameraType(custom, typeName)
        if (!type) {
          const names = mergeCameraTypes(custom)
            .map((t) => `${t.id} (${t.name})`)
            .join(', ')
          return { success: false, error: `Jenis kamera "${typeName}" tidak ditemukan. Tersedia: ${names}` }
        }

        let parentId: string | null = null
        if (args.parentId) {
          if (!entities.some((entity) => entity?.id === args.parentId)) {
            return { success: false, error: `Parent entity "${args.parentId}" tidak ditemukan di ${sceneRel}` }
          }
          parentId = args.parentId
        }

        const settings = resolveCameraTypeSettings(type, args.settings && typeof args.settings === 'object' ? args.settings : {})
        if (settings.isActive === undefined) settings.isActive = !sceneHasActiveCamera(entities)
        const transform = resolveCameraTypeTransform(type, transformOverrides(args))
        const baseName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : type.name
        const name = uniqueName(entities, baseName)

        let id = `camera_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
        while (entities.some((entity) => entity?.id === id)) {
          id = `camera_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
        }

        const entity = {
          id,
          name,
          active: true,
          static: false,
          tags: [],
          layer: 0,
          parentId,
          components: [
            {
              type: 'Transform',
              data: {
                position: transform.position ?? [0, 0, 0],
                rotation: transform.rotation ?? [0, 0, 0],
                scale: transform.scale ?? [1, 1, 1],
              },
            },
            { type: type.component, data: settings },
          ],
        }
        entities.push(entity)

        const after = JSON.stringify(scene, null, 2)
        fs.writeFileSync(fullPath, after, 'utf-8')
        options?.onDiff?.({
          id: `diff_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          file: sceneRel,
          kind: 'scene',
          action: 'modify',
          description: `Tambahkan ${type.name} "${name}"`,
          before,
          after,
          status: 'applied',
        })

        return {
          success: true,
          data: {
            scenePath: sceneRel,
            entityId: id,
            name,
            cameraType: { id: type.id, name: type.name },
            component: type.component,
            active: settings.isActive !== false,
            transform,
            settings,
          },
        }
      } catch (err: any) {
        return { success: false, error: err.message }
      }
    },
  },

  linden_camera_type_save: {
    name: 'linden_camera_type_save',
    description:
      'Menyimpan/memperbarui jenis kamera buatan user atau agent di project.linden.json (cameraTypes). Jenis ini ' +
      'langsung muncul di Hierarchy > Camera pada editor dan bisa dipakai linden_camera_add. Cocok untuk membuat ' +
      'preset sesuai model game, mis. kamera isometrik 2D atau kamera third-person MMORPG dengan lensa/DOF khusus. ' +
      'Nama tidak boleh sama dengan jenis bawaan (lihat linden_camera_types).',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Opsional: id jenis yang sudah ada untuk diperbarui.' },
        name: { type: 'string', description: 'Nama tampilan jenis kamera.' },
        description: { type: 'string', description: 'Keterangan singkat kegunaan kamera.' },
        component: {
          type: 'string',
          enum: ['CineCamera', 'Camera'],
          description: 'Default CineCamera (disarankan). Camera hanya untuk kompatibilitas scene lama.',
        },
        transform: {
          type: 'object',
          description: 'Transform default entity: { position: [x,y,z], rotation: [x,y,z], scale: [x,y,z] }.',
        },
        settings: {
          type: 'object',
          description:
            'Properti CineCamera: sensorWidth, sensorHeight, focalLength, fStop, focusMethod, focusDistance, ' +
            'dofEnabled, isOrthographic, orthoSize, near, far, dst.',
        },
      },
      required: ['name'],
    },
    async execute(projectPath: string, args: any, options?: any) {
      try {
        const name = typeof args.name === 'string' ? args.name.trim() : ''
        if (!name) return { success: false, error: 'name wajib diisi' }

        const current = readCustomTypes(projectPath)
        const builtin = BUILTIN_CAMERA_TYPES.find((type) => type.name.toLowerCase() === name.toLowerCase())
        if (builtin) {
          return {
            success: false,
            error: `"${name}" adalah jenis kamera bawaan. Pakai langsung lewat linden_camera_add atau pilih nama lain.`,
          }
        }

        const byId = typeof args.id === 'string' && args.id.trim() ? current.find((type) => type.id === args.id) : undefined
        if (args.id && !byId) return { success: false, error: `Jenis kamera dengan id "${args.id}" tidak ditemukan` }
        const target = byId ?? current.find((type) => type.name.toLowerCase() === name.toLowerCase())
        const duplicate = current.find((type) => type.id !== target?.id && type.name.toLowerCase() === name.toLowerCase())
        if (duplicate) return { success: false, error: `Jenis kamera "${name}" sudah ada (id: ${duplicate.id})` }

        const component: CameraActorComponent =
          (args.component === 'Camera' ? 'Camera' : args.component === 'CineCamera' ? 'CineCamera' : target?.component) ??
          'CineCamera'
        const settings = normalizeCameraSettings(
          { ...(target?.settings ?? {}), ...(args.settings && typeof args.settings === 'object' ? args.settings : {}) },
          component
        )
        const transform = normalizeCameraTransform(
          args.transform && typeof args.transform === 'object' ? args.transform : target?.transform
        )

        let id = target?.id
        if (!id) {
          id = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : newCameraTypeId(name, current)
          if (BUILTIN_CAMERA_TYPES.some((type) => type.id === id) || current.some((type) => type.id === id)) {
            return { success: false, error: `id jenis kamera "${id}" sudah dipakai` }
          }
        }
        if (!id) return { success: false, error: 'id jenis kamera tidak valid' }

        const type: CameraTypeDefinition = {
          id,
          name,
          component,
          settings,
          ...(transform ? { transform } : {}),
          ...(typeof args.description === 'string' && args.description.trim()
            ? { description: args.description.trim() }
            : target?.description
              ? { description: target.description }
              : {}),
        }
        const next = target ? current.map((existing) => (existing.id === target.id ? type : existing)) : [...current, type]
        const saved = saveCustomTypes(
          projectPath,
          next,
          target ? `Perbarui jenis kamera "${name}"` : `Tambahkan jenis kamera "${name}"`,
          options
        )
        const savedType = saved.find((item) => item.id === id)
        if (!savedType) return { success: false, error: 'Jenis kamera ditolak saat normalisasi (nama/id duplikat)' }
        return { success: true, data: { type: savedType, customCount: saved.length } }
      } catch (err: any) {
        return { success: false, error: err.message }
      }
    },
  },

  linden_camera_type_delete: {
    name: 'linden_camera_type_delete',
    description: 'Menghapus jenis kamera buatan user/agent dari project.linden.json. Jenis bawaan tidak bisa dihapus.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Id jenis kamera yang akan dihapus.' },
        name: { type: 'string', description: 'Nama jenis kamera (alternatif id).' },
      },
    },
    async execute(projectPath: string, args: any, options?: any) {
      try {
        const query = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : typeof args.name === 'string' ? args.name.trim() : ''
        if (!query) return { success: false, error: 'id atau name wajib diisi' }
        if (BUILTIN_CAMERA_TYPES.some((type) => type.id === query || type.name.toLowerCase() === query.toLowerCase())) {
          return { success: false, error: `"${query}" adalah jenis kamera bawaan dan tidak bisa dihapus` }
        }
        const current = readCustomTypes(projectPath)
        const target = current.find(
          (type) => type.id === query || type.name.toLowerCase() === query.toLowerCase()
        )
        if (!target) {
          return {
            success: false,
            error: `Jenis kamera "${query}" tidak ditemukan. Tersedia: ${current.map((t) => `${t.id} (${t.name})`).join(', ') || '-'}`,
          }
        }
        const saved = saveCustomTypes(
          projectPath,
          current.filter((type) => type.id !== target.id),
          `Hapus jenis kamera "${target.name}"`,
          options
        )
        return { success: true, data: { deleted: target, customCount: saved.length } }
      } catch (err: any) {
        return { success: false, error: err.message }
      }
    },
  },
}
