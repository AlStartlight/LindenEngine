import type { EditorCommand } from './CommandStack'
import type { World } from '../../engine/ecs/World'
import {
  resolveCameraTypeSettings,
  resolveCameraTypeTransform,
  type CameraTypeDefinition,
  type CameraTypeTransform,
} from '../../shared/cameraTypes'

/** "Camera", "Camera 2", "Camera 3", ... in the current world */
export function uniqueCameraName(world: World, base: string): string {
  const name = base.trim() || 'Camera'
  if (!world.getEntities().some((entity) => entity.name === name)) return name
  let index = 2
  while (world.getEntities().some((entity) => entity.name === `${name} ${index}`)) index++
  return `${name} ${index}`
}

/** True when any entity already has an active camera component */
export function hasActiveCamera(world: World): boolean {
  return world.getEntities().some((entity) => {
    const camera = entity.getComponent('Camera') as { isActive?: boolean } | undefined
    return Boolean(camera) && camera?.isActive !== false
  })
}

export interface CreateCameraOptions {
  /** Per-instance component overrides, e.g. focalLength: 24 */
  settings?: Record<string, unknown>
  /** Per-instance transform overrides */
  transform?: CameraTypeTransform
  /** Selects the new entity through the callback after creation (also called on redo) */
  onCreated?: (entityId: string) => void
}

/**
 * Create a camera actor from a camera type as one undoable editor step.
 * The new camera is inactive when the scene already has an active camera, so adding a camera never
 * silently steals the game view; the type or an explicit `settings.isActive` can override that.
 */
export function createCameraEntityCommand(
  type: CameraTypeDefinition,
  parentId: string | null = null,
  options: CreateCameraOptions = {}
): EditorCommand {
  let createdId: string | null = null

  return {
    label: `Create ${type.name}`,
    do: (world: World) => {
      const entity = world.createEntity(uniqueCameraName(world, type.name), parentId, undefined, createdId || undefined)
      createdId = entity.id

      const transform = resolveCameraTypeTransform(type, options.transform)
      if (transform.position) {
        const [x, y, z] = transform.position
        entity.getTransform().setPosition(x, y, z)
      }
      if (transform.rotation) {
        const [x, y, z] = transform.rotation
        entity.getTransform().setRotation(x, y, z)
      }
      if (transform.scale) {
        const [x, y, z] = transform.scale
        entity.getTransform().setScale(x, y, z)
      }

      const settings = resolveCameraTypeSettings(type, options.settings)
      if (settings.isActive === undefined) settings.isActive = !hasActiveCamera(world)
      world.addComponent(entity.id, type.component, settings)
      options.onCreated?.(entity.id)
    },
    undo: (world: World) => {
      if (createdId && world.getEntity(createdId)) world.destroyEntity(createdId)
    },
  }
}
