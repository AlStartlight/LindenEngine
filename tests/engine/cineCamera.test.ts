import { describe, it, expect } from 'vitest'
import { CineCamera, Camera } from '../../engine/renderer/Components'
import { ComponentRegistry } from '../../engine/ecs/ComponentRegistry'
import { World } from '../../engine/ecs/World'
import { SceneSerializer } from '../../engine/scene/serializer'

describe('CineCamera', () => {
  it('derives a vertical FOV from a full-frame filmback and focal length', () => {
    const cam = new CineCamera()
    cam.sensorWidth = 36
    cam.focalLength = 15
    // 36 mm / 15 mm at 16:9 is ~68° vertical (the old ZELDA camera was 66°)
    expect(cam.getEffectiveFov(16 / 9)).toBeCloseTo(68.0, 0)

    cam.focalLength = 50
    // 36 mm / 50 mm at 16:9 is ~23° vertical, like UE5's 50 mm CineCamera
    expect(cam.getEffectiveFov(16 / 9)).toBeCloseTo(22.9, 0)
  })

  it('clamps focal length to the lens limits', () => {
    const cam = new CineCamera()
    cam.minFocalLength = 20
    cam.maxFocalLength = 100
    cam.focalLength = 20
    const atMin = cam.getEffectiveFov(16 / 9)
    cam.focalLength = 100
    const atMax = cam.getEffectiveFov(16 / 9)

    cam.focalLength = 5
    expect(cam.getEffectiveFov(16 / 9)).toBeCloseTo(atMin, 6)

    cam.focalLength = 500
    expect(cam.getEffectiveFov(16 / 9)).toBeCloseTo(atMax, 6)
  })

  it('maps f-stop to a shallower bokeh aperture and clones all film settings', () => {
    const cam = new CineCamera()
    cam.fStop = 1.4
    const wideOpen = cam.getBokehAperture()
    cam.fStop = 8
    expect(wideOpen).toBeGreaterThan(cam.getBokehAperture())

    cam.fStop = 2.8
    cam.focusMethod = 'tracking'
    cam.focusTarget = 'player'
    cam.dofEnabled = true
    const clone = cam.clone()
    expect(clone).toBeInstanceOf(CineCamera)
    expect(clone.focusTarget).toBe('player')
    expect(clone.focusMethod).toBe('tracking')
    expect(clone.dofEnabled).toBe(true)
    expect(clone.name).toBe('CineCamera')
  })

  it('is registered as a component and both cameras expose orthographic settings', () => {
    const def = ComponentRegistry.get('CineCamera')
    expect(def?.create()).toBeInstanceOf(CineCamera)
    expect(new Camera().isOrthographic).toBe(false)
    expect(new Camera().orthoSize).toBe(5)
  })

  it('round-trips filmback, lens and focus settings through a scene file', () => {
    const world = new World()
    const entity = world.createEntity('Main Camera')
    world.addComponent(entity.id, 'CineCamera', {
      sensorWidth: 23.76,
      focalLength: 50,
      fStop: 1.4,
      focusMethod: 'tracking',
      focusTarget: 'player',
      dofEnabled: true,
    })
    const json = SceneSerializer.serialize(world, 'Film')
    const again = new World()
    SceneSerializer.deserialize(json, again)
    const cam = again.getEntities()[0].getComponent('CineCamera') as CineCamera
    expect(cam).toBeInstanceOf(CineCamera)
    expect(cam.sensorWidth).toBe(23.76)
    expect(cam.focalLength).toBe(50)
    expect(cam.fStop).toBe(1.4)
    expect(cam.focusTarget).toBe('player')
    expect(cam.dofEnabled).toBe(true)
  })

  it('auto-upgrades a legacy Camera to CineCamera on scene load and keeps its framing', () => {
    const world = new World()
    const entity = world.createEntity('Main Camera')
    world.addComponent(entity.id, 'Camera', {
      fov: 75,
      near: 0.2,
      far: 500,
      isActive: true,
    })

    const loaded = new World()
    SceneSerializer.deserialize(SceneSerializer.serialize(world, 'Legacy'), loaded)
    const upgraded = loaded.getEntities()[0]

    expect(upgraded.getComponents().some((c) => c.name === 'Camera')).toBe(false)
    const cam = upgraded.getComponent('CineCamera') as CineCamera
    expect(cam).toBeInstanceOf(CineCamera)
    expect(cam.near).toBe(0.2)
    expect(cam.far).toBe(500)
    expect(cam.getEffectiveFov(16 / 9)).toBeCloseTo(75, 1)
    // Legacy scripts can still look up "Camera"
    expect(upgraded.getComponent('Camera')).toBe(cam)
    expect(upgraded.hasComponent('Camera')).toBe(true)
  })

  it('keeps an explicit CineCamera when a legacy Camera is present and preserves ortho settings', () => {
    const world = new World()
    const entity = world.createEntity('Main Camera 2D')
    world.addComponent(entity.id, 'Camera', {
      near: 0.1,
      far: 1000,
      isOrthographic: true,
      orthoSize: 7.5,
      isActive: true,
    })

    const loaded = new World()
    SceneSerializer.deserialize(SceneSerializer.serialize(world, 'Legacy 2D'), loaded)
    const cam = loaded.getEntities()[0].getComponent('CineCamera') as CineCamera
    expect(cam.isOrthographic).toBe(true)
    expect(cam.orthoSize).toBe(7.5)

    const mixed = world.createEntity('Mixed Camera')
    world.addComponent(mixed.id, 'CineCamera', { focalLength: 50 })
    // Bypass World.addComponent (which now resolves "Camera" to the CineCamera) to model a scene
    // that was previously saved with both components on one entity.
    mixed.addComponent(Object.assign(new Camera(), { fov: 75 }))
    const reloaded = new World()
    SceneSerializer.deserialize(SceneSerializer.serialize(world, 'Mixed'), reloaded)
    const mixedEntity = reloaded.getEntities().find((e) => e.id === mixed.id)!
    expect(mixedEntity.getComponents().filter((c) => c.name === 'CineCamera')).toHaveLength(1)
    expect(mixedEntity.getComponents().some((c) => c.name === 'Camera')).toBe(false)
    expect((mixedEntity.getComponent('CineCamera') as CineCamera).focalLength).toBe(50)
  })
})
