import type { Entity } from '../ecs/Entity'
import { Camera, CineCamera } from '../renderer/Components'

const DEFAULT_ASPECT = 16 / 9
const DEFAULT_FOV = 45
const MIN_FOV = 1
const MAX_FOV = 178

/**
 * Focal length that reproduces a legacy vertical FOV with a 36 mm filmback at the given aspect.
 * A CineCamera derives its vertical FOV from the filmback width and output aspect, so the same
 * legacy FOV is only exact at the aspect it was authored for.
 */
export function verticalFovToFocalLength(fov: number, aspect: number, sensorWidth: number): number {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : DEFAULT_ASPECT
  const safeFov = Number.isFinite(fov) ? Math.min(MAX_FOV, Math.max(MIN_FOV, fov)) : DEFAULT_FOV
  const halfVertical = (safeFov * Math.PI) / 360
  return sensorWidth / (2 * safeAspect * Math.tan(halfVertical))
}

/**
 * Build a CineCamera from a legacy Camera without changing how the shot is framed.
 * Lens limits are widened when needed so the converted focal length is never clamped away.
 */
export function legacyCameraToCineCamera(camera: Camera): CineCamera {
  const cine = new CineCamera()
  cine.fov = camera.fov
  cine.aspect = camera.aspect
  cine.near = camera.near
  cine.far = camera.far
  cine.isActive = camera.isActive
  cine.isOrthographic = camera.isOrthographic
  cine.orthoSize = camera.orthoSize
  cine.backgroundColor = { ...camera.backgroundColor }

  const focal = verticalFovToFocalLength(camera.fov, camera.aspect, cine.sensorWidth)
  if (Number.isFinite(focal) && focal > 0) {
    cine.focalLength = focal
    cine.minFocalLength = Math.min(cine.minFocalLength, focal)
    cine.maxFocalLength = Math.max(cine.maxFocalLength, focal)
  }
  return cine
}

/**
 * Replace an entity's legacy Camera with an equivalent CineCamera. Entities that already carry a
 * CineCamera keep it (the CineCamera wins) and only drop the redundant Camera component.
 *
 * @returns true when the entity's camera components changed.
 */
export function upgradeLegacyCamera(entity: Entity): boolean {
  const components = entity.getComponents()
  const legacyCamera = components.find((comp) => comp.name === 'Camera') as Camera | undefined
  const hasCineCamera = components.some((comp) => comp.name === 'CineCamera')

  if (hasCineCamera) {
    if (!legacyCamera) return false
    entity.removeComponent('Camera')
    return true
  }
  if (!legacyCamera) return false

  const cine = legacyCameraToCineCamera(legacyCamera)
  entity.removeComponent('Camera')
  entity.addComponent(cine)
  return true
}
