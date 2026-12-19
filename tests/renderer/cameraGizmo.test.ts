import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { World } from '../../engine/ecs/World'
import { SceneBridge } from '../../engine/scene/SceneBridge'
import { CAMERA_GIZMO } from '../../engine/renderer/cameraGizmo'

function frustumWidth(scene: THREE.Scene, name: string): number {
  const cameraGroup = scene.getObjectByName(name)!
  const gizmo = cameraGroup.getObjectByName(CAMERA_GIZMO)!
  const frustum = gizmo.getObjectByName('__camera_frustum__') as THREE.LineSegments
  frustum.geometry.computeBoundingBox()
  const box = frustum.geometry.boundingBox!
  return box.max.x - box.min.x
}

describe('editor camera gizmos', () => {
  it('is rendered only by the editor bridge, with a body and frustum, and follows lens changes', () => {
    const world = new World()
    const entity = world.createEntity('Main Camera')
    world.addComponent(entity.id, 'CineCamera', { focalLength: 50 })

    const playerScene = new THREE.Scene()
    new SceneBridge(world).attach(playerScene)
    expect(playerScene.getObjectByName('Main Camera')!.getObjectByName(CAMERA_GIZMO)).toBeUndefined()

    const editorScene = new THREE.Scene()
    new SceneBridge(world, { cameraGizmos: true }).attach(editorScene)
    const group = editorScene.getObjectByName('Main Camera')!
    const gizmo = group.getObjectByName(CAMERA_GIZMO)!
    expect(gizmo).toBeTruthy()
    expect(gizmo.getObjectByName('__camera_body__')).toBeTruthy()
    expect(gizmo.getObjectByName('__camera_frustum__')).toBeTruthy()

    const narrow = frustumWidth(editorScene, 'Main Camera')
    world.setProperty(entity.id, 'CineCamera', 'focalLength', 15)
    const wide = frustumWidth(editorScene, 'Main Camera')
    expect(wide).toBeGreaterThan(narrow)
  })

  it('updates the frustum for an orthographic camera and removes the guide with the component', () => {
    const world = new World()
    const entity = world.createEntity('2D Camera')
    world.addComponent(entity.id, 'CineCamera', { isOrthographic: true, orthoSize: 4 })
    const scene = new THREE.Scene()
    new SceneBridge(world, { cameraGizmos: true }).attach(scene)

    expect(frustumWidth(scene, '2D Camera')).toBeCloseTo(4 * 2 * (16 / 9), 4)
    world.setProperty(entity.id, 'CineCamera', 'orthoSize', 10)
    expect(frustumWidth(scene, '2D Camera')).toBeCloseTo(10 * 2 * (16 / 9), 4)

    world.removeComponent(entity.id, 'CineCamera')
    expect(scene.getObjectByName('2D Camera')!.getObjectByName(CAMERA_GIZMO)).toBeUndefined()
  })
})
