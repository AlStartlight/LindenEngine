import { describe, expect, it } from 'vitest'
import { World } from '../../engine/ecs/World'
import { CommandStack } from '../../editor/commands/CommandStack'
import { createCameraEntityCommand, hasActiveCamera } from '../../editor/commands/cameraCommands'
import { CineCamera } from '../../engine/renderer/Components'
import { BUILTIN_CAMERA_TYPES, findCameraType } from '../../shared/cameraTypes'

const builtin = (name: string) => findCameraType([], name)!

describe('camera entity creation commands', () => {
  it('creates an active CineCamera with the type transform when the scene has no camera', () => {
    const world = new World()
    const stack = new CommandStack(world)
    const created: string[] = []

    stack.execute(createCameraEntityCommand(builtin('Camera'), null, { onCreated: (id) => created.push(id) }))
    const camera = world.getEntities()[0]
    expect(created).toEqual([camera.id])
    expect(camera.name).toBe('Camera')
    expect(camera.getComponent('CineCamera')).toBeInstanceOf(CineCamera)
    expect(camera.getTransform().position).toEqual({ x: 0, y: 2, z: 8 })
    expect(camera.getTransform().rotation).toEqual({ x: -14, y: 0, z: 0 })
    expect((camera.getComponent('CineCamera') as CineCamera).isActive).toBe(true)
    expect(hasActiveCamera(world)).toBe(true)
  })

  it('adds later cameras inactive with unique names so a new camera never steals the game view', () => {
    const world = new World()
    const stack = new CommandStack(world)
    stack.execute(createCameraEntityCommand(builtin('Camera'), null))
    stack.execute(createCameraEntityCommand(builtin('Camera'), null))

    const entities = world.getEntities()
    expect(entities.map((entity) => entity.name)).toEqual(['Camera', 'Camera 2'])
    expect((entities[0].getComponent('CineCamera') as CineCamera).isActive).toBe(true)
    expect((entities[1].getComponent('CineCamera') as CineCamera).isActive).toBe(false)
  })

  it('applies built-in genre presets (MMORPG third person, 2D orthographic) and instance overrides', () => {
    const world = new World()
    const stack = new CommandStack(world)
    stack.execute(createCameraEntityCommand(builtin('Third Person Camera (MMORPG)'), null))
    stack.execute(
      createCameraEntityCommand(builtin('Orthographic Camera (2D)'), null, {
        settings: { orthoSize: 12, isActive: true },
        transform: { position: [0, 0, 50] },
      })
    )

    const thirdPerson = world.getEntities()[0]
    expect(thirdPerson.getTransform().position).toEqual({ x: 0, y: 3, z: 8 })
    expect((thirdPerson.getComponent('CineCamera') as CineCamera).focalLength).toBe(35)

    const ortho = world.getEntities()[1]
    const camera = ortho.getComponent('CineCamera') as CineCamera
    expect(camera.isOrthographic).toBe(true)
    expect(camera.orthoSize).toBe(12)
    expect(camera.isActive).toBe(true)
    expect(ortho.getTransform().position).toEqual({ x: 0, y: 0, z: 50 })
  })

  it('parents a camera when created from an entity and supports a fully custom type', () => {
    const world = new World()
    const stack = new CommandStack(world)
    const player = world.createEntity('Player')
    const custom = {
      id: 'camera-custom',
      name: 'Wide Action Cam',
      component: 'CineCamera' as const,
      transform: { position: [0, 2, 6] },
      settings: { focalLength: 18, near: 0.05, dofEnabled: true },
    }

    stack.execute(createCameraEntityCommand(custom, player.id))
    const cameraEntity = world.getEntities().find((entity) => entity !== player)!
    expect(cameraEntity.parentId).toBe(player.id)
    const camera = cameraEntity.getComponent('CineCamera') as CineCamera
    expect(camera.focalLength).toBe(18)
    expect(camera.near).toBe(0.05)
    expect(camera.dofEnabled).toBe(true)
  })

  it('undo removes the camera and redo restores the same entity id', () => {
    const world = new World()
    const stack = new CommandStack(world)
    stack.execute(createCameraEntityCommand(builtin('Cine Camera'), null))
    const id = world.getEntities()[0].id

    stack.undo()
    expect(world.getEntities()).toHaveLength(0)

    stack.redo()
    expect(world.getEntities()).toHaveLength(1)
    expect(world.getEntities()[0].id).toBe(id)
  })

  it('ships the expected built-in count (no accidental duplicate preset names)', () => {
    const names = BUILTIN_CAMERA_TYPES.map((type) => type.name.toLowerCase())
    expect(new Set(names).size).toBe(names.length)
  })
})
