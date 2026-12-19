import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LINDEN_TOOLS } from '../../electron/agent/lindenTools'

let dir: string
let scenePath: string
let configPath: string

const readScene = () => JSON.parse(fs.readFileSync(scenePath, 'utf-8'))
const readConfig = () => JSON.parse(fs.readFileSync(configPath, 'utf-8'))
const run = (name: string, args: unknown, options: any = {}) => LINDEN_TOOLS[name].execute(dir, args as any, options)

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linden-camera-tools-'))
  fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true })
  configPath = path.join(dir, 'project.linden.json')
  fs.writeFileSync(configPath, JSON.stringify({ name: 'Camera Test', version: '1.0.0' }, null, 2))
  scenePath = path.join(dir, 'scenes/Main.lscene')
  fs.writeFileSync(
    scenePath,
    JSON.stringify(
      {
        format: 'linden-scene',
        version: 2,
        name: 'Main',
        settings: {},
        entities: [
          {
            id: 'player',
            name: 'Player',
            parentId: null,
            components: [{ type: 'Transform', data: { position: [0, 0, 0] } }],
          },
        ],
      },
      null,
      2
    )
  )
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('agent camera tools', () => {
  it('lists built-in camera types and genre presets', async () => {
    const res = await run('linden_camera_types', {})
    expect(res.success).toBe(true)
    const names = res.data.types.map((type: any) => type.name)
    expect(names).toContain('Camera')
    expect(names).toContain('Cine Camera')
    expect(names).toContain('Third Person Camera (MMORPG)')
    expect(names).toContain('Orthographic Camera (2D)')
    expect(res.data.customCount).toBe(0)
  })

  it('saves a reusable custom camera type to project.linden.json and emits a config diff', async () => {
    const diffs: any[] = []
    const res = await run(
      'linden_camera_type_save',
      {
        name: 'Isometric 2D',
        description: 'Fixed orthographic camera for 2D games',
        settings: { isOrthographic: true, orthoSize: 8, near: 0.1 },
        transform: { position: [0, 0, 20], rotation: [0, 0, 0] },
      },
      { onDiff: (diff: any) => diffs.push(diff) }
    )
    expect(res.success).toBe(true)
    expect(res.data.type.id).toBe('camera-isometric-2d')
    expect(res.data.type.settings.isOrthographic).toBe(true)
    expect(diffs).toHaveLength(1)
    expect(diffs[0].kind).toBe('config')
    expect(diffs[0].file).toBe('project.linden.json')

    const listed = await run('linden_camera_types', {})
    expect(listed.data.customCount).toBe(1)
    expect(listed.data.types.some((type: any) => type.name === 'Isometric 2D' && type.builtin === false)).toBe(true)
  })

  it('adds cameras by type without replacing existing entities and keeps only the first active', async () => {
    await run('linden_camera_type_save', {
      name: 'Isometric 2D',
      settings: { isOrthographic: true, orthoSize: 8 },
      transform: { position: [0, 0, 20] },
    })
    const diffs: any[] = []

    const first = await run('linden_camera_add', { type: 'Isometric 2D', name: 'Main Camera' })
    const second = await run('linden_camera_add', {
      type: 'Third Person Camera (MMORPG)',
      settings: { focalLength: 24 },
    })
    expect(first.success).toBe(true)
    expect(second.success).toBe(true)

    const scene = readScene()
    expect(scene.entities).toHaveLength(3)
    expect(scene.entities[0].name).toBe('Player')

    const main = scene.entities.find((entity: any) => entity.id === first.data.entityId)
    expect(main.name).toBe('Main Camera')
    expect(main.components[0]).toMatchObject({ type: 'Transform', data: { position: [0, 0, 20] } })
    const mainCamera = main.components.find((component: any) => component.type === 'CineCamera')
    expect(mainCamera.data).toMatchObject({ isOrthographic: true, orthoSize: 8, isActive: true })

    const third = scene.entities.find((entity: any) => entity.id === second.data.entityId)
    const thirdCamera = third.components.find((component: any) => component.type === 'CineCamera')
    expect(thirdCamera.data).toMatchObject({ focalLength: 24, isActive: false })
    expect(second.data.active).toBe(false)

    expect(await run('linden_camera_add', { type: 'Nope' })).toMatchObject({ success: false })
    expect(await run('linden_camera_add', { type: 'Camera', parentId: 'missing' })).toMatchObject({ success: false })
    expect(diffs).toHaveLength(0)
  })

  it('allows a later camera to be active explicitly and emits a scene diff', async () => {
    const diffs: any[] = []
    await run('linden_camera_add', { type: 'Camera' })
    const res = await run(
      'linden_camera_add',
      { type: 'Cine Camera', settings: { isActive: true }, position: [1, 2, 3] },
      { onDiff: (diff: any) => diffs.push(diff) }
    )
    expect(res.success).toBe(true)
    const scene = readScene()
    const added = scene.entities.find((entity: any) => entity.id === res.data.entityId)
    const camera = added.components.find((component: any) => component.type === 'CineCamera')
    expect(camera.data.isActive).toBe(true)
    expect(added.components[0].data.position).toEqual([1, 2, 3])
    expect(diffs).toHaveLength(1)
    expect(diffs[0].kind).toBe('scene')
  })

  it('protects built-in types from deletion and deletes custom ones', async () => {
    expect(await run('linden_camera_type_delete', { name: 'Camera' })).toMatchObject({ success: false })
    await run('linden_camera_type_save', { name: 'Temporary Cam' })
    expect(readConfig().cameraTypes).toHaveLength(1)

    const res = await run('linden_camera_type_delete', { name: 'Temporary Cam' })
    expect(res.success).toBe(true)
    expect(res.data.deleted.name).toBe('Temporary Cam')
    expect(readConfig().cameraTypes).toEqual([])
  })
})
