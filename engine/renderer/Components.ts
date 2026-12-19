import { Component, Transform } from '../ecs/Component'

// Re-export Transform for convenience
export { Transform }

/**
 * MeshRenderer Component
 */
export class MeshRenderer extends Component {
  public meshId: string = ''
  public materialId: string = ''
  public castShadow: boolean = true
  public receiveShadow: boolean = true
  public isVisible: boolean = true
  /** PBR material: { preset: 'wood_teak', ...overrides } (engine/materials). Empty = color/roughness/metalness */
  public material: Record<string, any> = {}

  constructor(meshId: string = '', materialId: string = '') {
    super('MeshRenderer')
    this.meshId = meshId
    this.materialId = materialId
  }

  clone(): MeshRenderer {
    const cloned = new MeshRenderer(this.meshId, this.materialId)
    cloned.castShadow = this.castShadow
    cloned.receiveShadow = this.receiveShadow
    cloned.isVisible = this.isVisible
    cloned.material = JSON.parse(JSON.stringify(this.material ?? {}))
    for (const key of ['primitive', 'color', 'roughness', 'metalness', 'size'] as const) {
      if ((this as any)[key] !== undefined) (cloned as any)[key] = JSON.parse(JSON.stringify((this as any)[key]))
    }
    return cloned
  }
}

/**
 * Camera Component
 */
export class Camera extends Component {
  public fov: number = 45
  public aspect: number = 16 / 9
  public near: number = 0.1
  public far: number = 1000
  public isActive: boolean = true
  /** Orthographic projection; `fov` is ignored and `orthoSize` is the half-height in world units */
  public isOrthographic: boolean = false
  public orthoSize: number = 5
  public backgroundColor = { r: 0.1, g: 0.1, b: 0.1, a: 1 }

  constructor(name: string = 'Camera') {
    super(name)
  }

  getProjectionMatrix(): Float32Array {
    // Implement perspective projection matrix
    const f = 1 / Math.tan(this.fov / 2)
    const nf = 1 / (this.near - this.far)

    return new Float32Array([
      f / this.aspect,
      0,
      0,
      0,
      0,
      f,
      0,
      0,
      0,
      0,
      (this.far + this.near) * nf,
      -1,
      0,
      0,
      2 * this.far * this.near * nf,
      0,
    ])
  }

  clone(): Camera {
    const cloned = new Camera()
    cloned.fov = this.fov
    cloned.aspect = this.aspect
    cloned.near = this.near
    cloned.far = this.far
    cloned.isActive = this.isActive
    cloned.isOrthographic = this.isOrthographic
    cloned.orthoSize = this.orthoSize
    return cloned
  }
}

const clampNumber = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min

/**
 * CineCamera Component — film camera modelled after Unreal Engine's CineCameraActor.
 *
 * Instead of a raw FOV, the lens is described with a filmback (sensor size in mm) and a focal
 * length in mm, exactly like UE5's Filmback / Lens / Focus settings. The runtime derives the
 * vertical FOV from `sensorWidth` and `focalLength` for the current output aspect ratio, and can
 * drive the DOF post-process from `focusMethod`, `focusTarget`, `focusDistance` and `fStop`.
 *
 * A CineCamera replaces a Camera on the same entity: it is the active game camera when its
 * `isActive` is true. `Camera` remains the lightweight FOV-based camera.
 */
export class CineCamera extends Camera {
  // --- Filmback Settings (mm) -------------------------------------------------------------
  /** Sensor width in millimetres. 36 mm = full frame, 23.76 mm = UE5 16:9 filmback. */
  public sensorWidth: number = 36
  /** Sensor height in millimetres (informational; FOV is derived from width + output aspect). */
  public sensorHeight: number = 24
  // --- Lens Settings ----------------------------------------------------------------------
  public focalLength: number = 35
  public minFocalLength: number = 8
  public maxFocalLength: number = 300
  public fStop: number = 2.8
  public minFStop: number = 1.2
  public maxFStop: number = 22
  // --- Focus Settings ---------------------------------------------------------------------
  public focusMethod: 'manual' | 'tracking' = 'manual'
  /** Manual focus distance from the camera in metres (used when no focusTarget is set). */
  public focusDistance: number = 10
  /** Entity id to focus on; when set the runtime tracks this entity's origin. */
  public focusTarget: string = ''
  /** Auto-focus smoothing (1/s); 0 snaps immediately. */
  public focusSmoothing: number = 6
  // --- Depth of field ---------------------------------------------------------------------
  public dofEnabled: boolean = false
  /** Maximum blur radius of the bokeh pass (screen-space UV), 0.01 is a good cinematic start. */
  public bokehMaxBlur: number = 0.01

  constructor() {
    super('CineCamera')
  }

  /** Vertical FOV in degrees for the given aspect, derived from filmback + focal length. */
  getEffectiveFov(aspect: number = 16 / 9): number {
    const focal = clampNumber(this.focalLength, this.minFocalLength, this.maxFocalLength)
    const sensorWidth = Math.max(0.001, this.sensorWidth)
    const safeAspect = Math.max(0.0001, aspect)
    // UE's lens FOV is horizontal for the filmback; Three.js PerspectiveCamera.fov is vertical.
    const halfHorizontal = Math.atan(sensorWidth / (2 * focal))
    const halfVertical = Math.atan(Math.tan(halfHorizontal) / safeAspect)
    return (2 * Math.atan(Math.max(0, Math.tan(halfVertical))) * 180) / Math.PI
  }

  /** Convert the physical f-stop into the BokehPass aperture uniform (2.8 → 0.025). */
  getBokehAperture(): number {
    const stop = clampNumber(this.fStop, this.minFStop, this.maxFStop)
    return 0.025 * (2.8 / stop)
  }

  override clone(): CineCamera {
    const cloned = new CineCamera()
    cloned.fov = this.fov
    cloned.aspect = this.aspect
    cloned.near = this.near
    cloned.far = this.far
    cloned.isActive = this.isActive
    cloned.isOrthographic = this.isOrthographic
    cloned.orthoSize = this.orthoSize
    cloned.backgroundColor = { ...this.backgroundColor }
    cloned.sensorWidth = this.sensorWidth
    cloned.sensorHeight = this.sensorHeight
    cloned.focalLength = this.focalLength
    cloned.minFocalLength = this.minFocalLength
    cloned.maxFocalLength = this.maxFocalLength
    cloned.fStop = this.fStop
    cloned.minFStop = this.minFStop
    cloned.maxFStop = this.maxFStop
    cloned.focusMethod = this.focusMethod
    cloned.focusDistance = this.focusDistance
    cloned.focusTarget = this.focusTarget
    cloned.focusSmoothing = this.focusSmoothing
    cloned.dofEnabled = this.dofEnabled
    cloned.bokehMaxBlur = this.bokehMaxBlur
    return cloned
  }
}

/**
 * Light Component
 */
export enum LightType {
  DIRECTIONAL = 'directional',
  POINT = 'point',
  SPOT = 'spot',
}

export class Light extends Component {
  public type: LightType = LightType.DIRECTIONAL
  public color = { r: 1, g: 1, b: 1 }
  public intensity: number = 1
  public range: number = 100
  public castShadow: boolean = true

  constructor(type: LightType = LightType.DIRECTIONAL) {
    super('Light')
    this.type = type
  }

  clone(): Light {
    const cloned = new Light(this.type)
    cloned.color = { ...this.color }
    cloned.intensity = this.intensity
    cloned.range = this.range
    cloned.castShadow = this.castShadow
    return cloned
  }
}

/**
 * RigidBody Component untuk physics
 */
export class RigidBody extends Component {
  public mass: number = 1
  public isStatic: boolean = false
  public useGravity: boolean = true
  public velocity = { x: 0, y: 0, z: 0 }
  public angularVelocity = { x: 0, y: 0, z: 0 }
  public drag: number = 0.1
  public angularDrag: number = 0.05

  constructor() {
    super('RigidBody')
  }

  applyForce(force: { x: number; y: number; z: number }, deltaTime: number): void {
    if (this.isStatic) return

    const acceleration = {
      x: force.x / this.mass,
      y: force.y / this.mass,
      z: force.z / this.mass,
    }

    this.velocity.x += acceleration.x * deltaTime
    this.velocity.y += acceleration.y * deltaTime
    this.velocity.z += acceleration.z * deltaTime

    // Apply drag
    this.velocity.x *= 1 - this.drag
    this.velocity.y *= 1 - this.drag
    this.velocity.z *= 1 - this.drag
  }

  clone(): RigidBody {
    const cloned = new RigidBody()
    cloned.mass = this.mass
    cloned.isStatic = this.isStatic
    cloned.useGravity = this.useGravity
    cloned.drag = this.drag
    cloned.angularDrag = this.angularDrag
    return cloned
  }
}

/**
 * Collider Component
 */
export enum ColliderType {
  BOX = 'box',
  SPHERE = 'sphere',
  CAPSULE = 'capsule',
  MESH = 'mesh',
}

export class Collider extends Component {
  public type: ColliderType = ColliderType.BOX
  public isTrigger: boolean = false
  public size = { x: 1, y: 1, z: 1 }
  public offset = { x: 0, y: 0, z: 0 }
  public radius: number = 0.5

  constructor(type: ColliderType = ColliderType.BOX) {
    super('Collider')
    this.type = type
  }

  clone(): Collider {
    const cloned = new Collider(this.type)
    cloned.isTrigger = this.isTrigger
    cloned.size = { ...this.size }
    cloned.offset = { ...this.offset }
    cloned.radius = this.radius
    return cloned
  }
}
