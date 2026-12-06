import * as THREE from 'three'
import type { ParticleEmitter } from './ParticleEmitter'
import { ParticleSim, parseGradient, sampleCurve, sampleGradient, type Pose, type Rgba } from './ParticleSim'
import { isSpriteKind, spriteTexture } from './sprites'

/** Name of the particle group under an entity group */
export const PARTICLES = '__particles__'

export interface ParticleRenderOptions {
  /** WebGPURenderer needs a node material; default webgl2 */
  backend?: 'webgl2' | 'webgpu'
  /** Quality cap on ParticleEmitter.maxParticles */
  maxParticlesCap?: number
  /** Quality cap on ParticleEmitter.light */
  allowLights?: boolean
  /** Project textures for ParticleEmitter.texture = 'assets/...' */
  loadTexture?: (path: string, srgb: boolean) => THREE.Texture | null
  /** Scene-scoped pool so adding/removing particle lights never changes scene light count */
  lightPool?: ParticleLightPool
}

/**
 * Pool of PointLights kept attached to the scene at intensity = 0 when idle.
 * Reusing lights without removing them from THREE.Scene avoids invalidating compiled
 * WebGPU/WebGL shader pipelines across all scene meshes when emitters are destroyed or spawned.
 */
export class ParticleLightPool {
  readonly group = new THREE.Group()
  private idle: THREE.PointLight[] = []

  constructor(scene?: THREE.Scene) {
    this.group.name = '__particle_light_pool__'
    if (scene) scene.add(this.group)
  }

  acquire(color: string, distance = 8, decay = 2): THREE.PointLight {
    const light = this.idle.pop()
    if (light) {
      light.color.set(color)
      light.distance = distance
      light.decay = decay
      light.intensity = 0
      return light
    }
    const created = new THREE.PointLight(new THREE.Color(color), 0, distance, decay)
    created.castShadow = false
    this.group.add(created)
    return created
  }

  release(light: THREE.PointLight): void {
    light.intensity = 0
    if (!this.idle.includes(light)) this.idle.push(light)
  }

  dispose(): void {
    for (const child of [...this.group.children]) {
      const light = child as THREE.Light
      if (light.isLight) light.dispose()
      this.group.remove(child)
    }
    this.group.parent?.remove(this.group)
    this.idle.length = 0
  }
}

interface MaterialOptions {
  map: THREE.Texture | null
  blending: 'additive' | 'normal'
  alpha: THREE.InstancedBufferAttribute
}

/** WebGL: built-in basic material with per-instance alpha patched in */
export function createWebGLParticleMaterial(opts: MaterialOptions): THREE.Material {
  const material = new THREE.MeshBasicMaterial({
    map: opts.map,
    transparent: true,
    depthWrite: false,
    blending: opts.blending === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
  })
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'attribute float instanceAlpha;\nvarying float vInstanceAlpha;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvInstanceAlpha = instanceAlpha;')
    shader.fragmentShader =
      'varying float vInstanceAlpha;\n' +
      shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.a *= vInstanceAlpha;')
  }
  material.customProgramCacheKey = () => 'linden-particles'
  return material
}

let webgpuParticleModules: Promise<[typeof import('three/webgpu'), typeof import('three/tsl')]> | null = null

/** WebGPU: node material reading the same per-instance alpha attribute */
export async function createWebGPUParticleMaterial(opts: MaterialOptions): Promise<THREE.Material> {
  webgpuParticleModules ??= Promise.all([import('three/webgpu'), import('three/tsl')])
  const [{ MeshBasicNodeMaterial }, { instancedBufferAttribute }] = await webgpuParticleModules
  const material = new MeshBasicNodeMaterial({
    map: opts.map,
    transparent: true,
    depthWrite: false,
    blending: opts.blending === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
  })
  material.opacityNode = instancedBufferAttribute(opts.alpha as any, 'float')
  return material as unknown as THREE.Material
}

/**
 * One emitter: a ParticleSim drawn as camera-facing quads in one InstancedMesh, plus an optional
 * flickering PointLight. `object` goes under the entity's group.
 */
export class ParticleSystem {
  readonly object = new THREE.Group()
  readonly sim: ParticleSim
  readonly mesh: THREE.InstancedMesh
  private alpha: THREE.InstancedBufferAttribute
  private light: THREE.PointLight | null = null
  private lightPool: ParticleLightPool | null = null
  private gradient
  private sizeKeys
  private worldSpace: boolean
  private lightBase = 0
  private flicker = 0
  private clock = 0
  private camQuat = new THREE.Quaternion()
  private pose: Pose = { position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } }
  private ownedMap: THREE.Texture | null
  // Scratch math objects to avoid per-frame allocations in writeInstances / syncPose
  private tmpMat = new THREE.Matrix4()
  private tmpPos = new THREE.Vector3()
  private tmpScale = new THREE.Vector3()
  private tmpQuat = new THREE.Quaternion()
  private tmpColor: Rgba = { r: 1, g: 1, b: 1, a: 1 }

  constructor(
    readonly emitter: ParticleEmitter,
    material: THREE.Material,
    alpha: THREE.InstancedBufferAttribute,
    opts: ParticleRenderOptions,
    ownedMap: THREE.Texture | null
  ) {
    const config = emitter.toConfig(opts.maxParticlesCap ?? Infinity)
    this.sim = new ParticleSim(config)
    this.gradient = parseGradient(config.color)
    this.sizeKeys = config.size
    this.worldSpace = emitter.space !== 'local'
    this.alpha = alpha
    this.ownedMap = ownedMap

    const geometry = new THREE.PlaneGeometry(1, 1)
    geometry.setAttribute('instanceAlpha', alpha)
    this.mesh = new THREE.InstancedMesh(geometry, material, this.sim.capacity)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    // Allocates instanceColor before the first compile so the shader includes it
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1))
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage)
    this.mesh.count = 0
    // Instances move every frame, so the cached bounding sphere would cull them wrongly
    this.mesh.frustumCulled = false
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    this.mesh.onBeforeRender = (_r, _s, camera) => {
      camera.getWorldQuaternion(this.camQuat)
    }

    this.object.name = PARTICLES
    this.object.add(this.mesh)
    if (this.worldSpace) this.object.matrixAutoUpdate = false

    const light = emitter.light
    if (light?.enabled && opts.allowLights !== false) {
      this.lightBase = Math.max(light.intensity ?? 0, 0)
      this.flicker = Math.min(Math.max(light.flicker ?? 0, 0), 1)
      const color = light.color ?? '#ffaa55'
      if (opts.lightPool) {
        this.lightPool = opts.lightPool
        this.light = opts.lightPool.acquire(color, 8, 2)
      } else {
        this.light = new THREE.PointLight(new THREE.Color(color), 0, 8, 2)
        this.light.castShadow = false
        this.object.add(this.light)
      }
    }

    emitter._attached = true
    emitter._commands = []
    if (emitter.playOnStart !== false) this.sim.play()
  }

  get pointLight(): THREE.PointLight | null {
    return this.light
  }

  /** Advance and redraw; returns true once when a non-looping emitter finished */
  update(dt: number): boolean {
    this.syncPose()
    for (const cmd of this.emitter._commands) {
      if (cmd.kind === 'play') this.sim.play()
      else if (cmd.kind === 'stop') this.sim.stop(cmd.clear)
      else this.sim.burst(cmd.count, this.pose)
    }
    this.emitter._commands.length = 0

    const finished = this.sim.step(dt, this.pose)
    this.writeInstances()
    this.updateLight(dt)
    return finished
  }

  /** Simulate ahead (previews) so a looping emitter is not empty on its first frame */
  prewarm(seconds: number, step = 1 / 30): void {
    this.syncPose()
    for (let t = 0; t < seconds; t += step) this.sim.step(step, this.pose)
    this.writeInstances()
  }

  /** World space: emit from the entity's world pose and cancel its transform on the group */
  private syncPose(): void {
    const parent = this.object.parent
    if (!this.worldSpace || !parent) return
    parent.updateWorldMatrix(true, false)
    // Instance positions are already world space
    this.object.matrix.copy(parent.matrixWorld).invert()
    this.object.matrixWorldNeedsUpdate = true
    parent.matrixWorld.decompose(this.tmpPos, this.tmpQuat, this.tmpScale)
    this.pose.position.x = this.tmpPos.x
    this.pose.position.y = this.tmpPos.y
    this.pose.position.z = this.tmpPos.z
    this.pose.quaternion.x = this.tmpQuat.x
    this.pose.quaternion.y = this.tmpQuat.y
    this.pose.quaternion.z = this.tmpQuat.z
    this.pose.quaternion.w = this.tmpQuat.w
  }

  private writeInstances(): void {
    const sim = this.sim
    const m = this.tmpMat
    const pos = this.tmpPos
    const scale = this.tmpScale
    // Billboard: instance rotation in mesh space that faces the last rendering camera
    const rot = this.worldSpace ? this.camQuat : this.mesh.getWorldQuaternion(this.tmpQuat).invert().multiply(this.camQuat)
    const colors = this.mesh.instanceColor!.array as Float32Array
    const alphas = this.alpha.array as Float32Array
    const c = this.tmpColor
    for (let i = 0; i < sim.count; i++) {
      const t = sim.age[i] / sim.life[i]
      const s = Math.max(sampleCurve(this.sizeKeys, t) * sim.sizeJitter[i], 0)
      sampleGradient(this.gradient, t, c)
      pos.set(sim.px[i], sim.py[i], sim.pz[i])
      scale.set(s, s, s)
      m.compose(pos, rot, scale)
      this.mesh.setMatrixAt(i, m)
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
      alphas[i] = c.a
    }
    this.mesh.count = sim.count
    this.mesh.instanceMatrix.needsUpdate = true
    this.mesh.instanceColor!.needsUpdate = true
    this.alpha.needsUpdate = true
  }

  private updateLight(dt: number): void {
    if (!this.light) return
    this.clock += dt
    const active = Math.min(1, this.sim.count / Math.max(1, this.sim.capacity * 0.1))
    const wobble = 1 + this.flicker * 0.5 * (Math.sin(this.clock * 13.1) + Math.sin(this.clock * 7.3 + 1.7))
    this.light.intensity = this.lightBase * active * Math.max(wobble, 0)
    if (this.lightPool) {
      if (this.worldSpace) {
        const p = this.pose.position
        this.light.position.set(p.x, p.y, p.z)
      } else {
        this.object.getWorldPosition(this.tmpPos)
        this.light.position.copy(this.tmpPos)
      }
    } else if (this.worldSpace) {
      const p = this.pose.position
      this.light.position.set(p.x, p.y, p.z)
    }
  }

  dispose(): void {
    this.emitter._attached = false
    this.emitter._commands = []
    if (this.light && this.lightPool) {
      this.lightPool.release(this.light)
      this.light = null
      this.lightPool = null
    }
    this.mesh.geometry.dispose()
    ;(this.mesh.material as THREE.Material).dispose()
    this.ownedMap?.dispose()
    this.mesh.dispose()
    this.object.parent?.remove(this.object)
  }
}

function prepare(emitter: ParticleEmitter, opts: ParticleRenderOptions) {
  const capacity = emitter.toConfig(opts.maxParticlesCap ?? Infinity).maxParticles
  const alpha = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1)
  alpha.setUsage(THREE.DynamicDrawUsage)
  const tex = emitter.texture
  let map: THREE.Texture | null = null
  let owned: THREE.Texture | null = null
  if (isSpriteKind(tex)) map = spriteTexture(tex)
  else if (typeof tex === 'string' && tex && opts.loadTexture) owned = map = opts.loadTexture(tex, true)
  if (!map) map = spriteTexture('soft')
  return { alpha, map, owned, blending: emitter.blending === 'normal' ? ('normal' as const) : ('additive' as const) }
}

/** WebGL builds synchronously (visible at once in the editor); WebGPU waits for its node material chunk */
export function createParticleSystem(emitter: ParticleEmitter, opts: ParticleRenderOptions = {}): ParticleSystem | Promise<ParticleSystem> {
  const p = prepare(emitter, opts)
  if (opts.backend === 'webgpu') {
    return createWebGPUParticleMaterial({ map: p.map, blending: p.blending, alpha: p.alpha }).then(
      (material) => new ParticleSystem(emitter, material, p.alpha, opts, p.owned)
    )
  }
  const material = createWebGLParticleMaterial({ map: p.map, blending: p.blending, alpha: p.alpha })
  return new ParticleSystem(emitter, material, p.alpha, opts, p.owned)
}
