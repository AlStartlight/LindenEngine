import * as THREE from 'three'
import type { Camera } from './Components'
import { createPrimitiveGeometry } from './sceneFactory'

/** Child name of an entity's editor-only camera guide */
export const CAMERA_GIZMO = '__camera_gizmo__'

const ACTIVE_COLOR = 0xffb300
const INACTIVE_COLOR = 0x7c8aa5

const clamp = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min

/**
 * Editor-only camera actor guide: a small camera body plus the four edges of its view frustum,
 * drawn in local camera space (looking along -Z). The frustum matches the component's lens/FOV and
 * orthographic size, so the user can see where a camera points before pressing Play.
 */
export function createCameraGizmo(camera: Camera): THREE.Group {
  const active = camera.isActive !== false
  const color = active ? ACTIVE_COLOR : INACTIVE_COLOR
  const group = new THREE.Group()
  group.name = CAMERA_GIZMO
  group.userData.editorHelper = true
  group.userData.cameraGizmo = true

  // Camera body, 1 m primitive scaled to a readable ~35 cm marker
  const bodyGeometry = createPrimitiveGeometry('box')
  bodyGeometry.scale(0.38, 0.22, 0.18)
  const body = new THREE.Mesh(
    bodyGeometry,
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 })
  )
  body.name = '__camera_body__'
  group.add(body)

  // Lens sticking out of -Z (the camera's forward direction)
  const lensGeometry = createPrimitiveGeometry('cylinder')
  lensGeometry.rotateX(Math.PI / 2)
  lensGeometry.scale(0.2, 0.2, 0.26)
  const lens = new THREE.Mesh(
    lensGeometry,
    new THREE.MeshBasicMaterial({ color: 0x1f2937 })
  )
  lens.name = '__camera_lens__'
  lens.position.set(0, 0, -0.2)
  group.add(lens)

  const aspect = clamp(camera.aspect || 16 / 9, 0.01, 16)
  const depth = 2.5
  let halfHeight: number
  let halfWidth: number
  if (camera.isOrthographic) {
    halfHeight = clamp(camera.orthoSize || 5, 0.01, 1000)
    halfWidth = halfHeight * aspect
  } else {
    const fov =
      typeof (camera as unknown as { getEffectiveFov?: (a: number) => number }).getEffectiveFov === 'function'
        ? (camera as unknown as { getEffectiveFov: (a: number) => number }).getEffectiveFov(aspect)
        : camera.fov
    const halfFov = (clamp(fov, 1, 178) * Math.PI) / 360
    halfHeight = Math.tan(halfFov) * depth
    halfWidth = halfHeight * aspect
  }

  const far = [
    new THREE.Vector3(-halfWidth, halfHeight, -depth),
    new THREE.Vector3(halfWidth, halfHeight, -depth),
    new THREE.Vector3(halfWidth, -halfHeight, -depth),
    new THREE.Vector3(-halfWidth, -halfHeight, -depth),
  ]
  const origin = new THREE.Vector3(0, 0, 0)
  const points: THREE.Vector3[] = []
  for (let i = 0; i < far.length; i++) {
    const corner = far[i]
    points.push(origin, corner)
    points.push(corner, far[(i + 1) % far.length])
  }
  const frustumGeometry = new THREE.BufferGeometry().setFromPoints(points)
  const frustum = new THREE.LineSegments(
    frustumGeometry,
    new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: active ? 0.95 : 0.55,
      depthTest: false,
    })
  )
  frustum.name = '__camera_frustum__'
  frustum.renderOrder = 10
  group.add(frustum)

  return group
}
