import { describe, expect, it } from 'vitest'
import {
  BUILTIN_CAMERA_TYPES,
  findCameraType,
  mergeCameraTypes,
  newCameraTypeId,
  normalizeCameraSettings,
  normalizeCameraTypes,
  resolveCameraTypeSettings,
  resolveCameraTypeTransform,
} from '../../shared/cameraTypes'

describe('camera actor types', () => {
  it('ships built-ins for Unreal-style cameras and common game genres', () => {
    const names = BUILTIN_CAMERA_TYPES.map((type) => type.name)
    expect(names).toContain('Camera')
    expect(names).toContain('Cine Camera')
    expect(names).toContain('Third Person Camera (MMORPG)')
    expect(names).toContain('First Person Camera')
    expect(names).toContain('Orthographic Camera (2D)')
    // Every built-in new camera uses the canonical CineCamera component
    expect(BUILTIN_CAMERA_TYPES.every((type) => type.component === 'CineCamera')).toBe(true)
    expect(BUILTIN_CAMERA_TYPES.every((type) => type.settings.focalLength !== undefined)).toBe(true)
  })

  it('normalizes custom types: drops invalid entries, filters settings and generates ids from names', () => {
    const types = normalizeCameraTypes([
      {
        name: 'Isometric 2D',
        settings: { isOrthographic: true, orthoSize: 8, bogus: 'x', focalLength: Number.NaN, near: 0.1 },
        transform: { position: [0, 0, 20], rotation: [0, 0, 0], scale: [1, 1, 1], junk: true },
      },
      { name: 'Isometric 2D' },
      { settings: { focalLength: 20 } },
      { name: 'Bad Component', component: 'Nope', settings: { focalLength: 24 } },
    ])

    expect(types).toHaveLength(2)
    expect(types[0]).toMatchObject({
      id: 'camera-isometric-2d',
      name: 'Isometric 2D',
      component: 'CineCamera',
      builtin: false,
    })
    expect(types[0].settings).toEqual({ isOrthographic: true, orthoSize: 8, near: 0.1 })
    expect(types[0].transform).toEqual({ position: [0, 0, 20], rotation: [0, 0, 0], scale: [1, 1, 1] })
    expect(types[1].component).toBe('CineCamera')
  })

  it('never lets a custom type shadow a built-in id or repeat another custom id', () => {
    const types = normalizeCameraTypes([
      { id: 'camera-cine', name: 'Pretend Cine' },
      { id: 'my-cam', name: 'One' },
      { id: 'my-cam', name: 'Two' },
    ])
    expect(types.map((type) => type.name)).toEqual(['One'])
    expect(mergeCameraTypes([{ id: 'camera-cine', name: 'Pretend Cine' }])).toHaveLength(BUILTIN_CAMERA_TYPES.length)
  })

  it('finds types by id or display name and merges per-instance overrides', () => {
    const custom = [{ id: 'cam-isometric', name: 'Isometric 2D', component: 'CineCamera', settings: { orthoSize: 8 } }]
    expect(findCameraType(custom, 'camera-third-person')?.name).toBe('Third Person Camera (MMORPG)')
    expect(findCameraType(custom, 'third person camera (mmorpg)')?.id).toBe('camera-third-person')
    expect(findCameraType(custom, 'Isometric 2D')?.id).toBe('cam-isometric')
    expect(findCameraType(custom, 'missing')).toBeUndefined()

    const type = findCameraType(custom, 'Isometric 2D')!
    expect(resolveCameraTypeSettings(type, { orthoSize: 10, isActive: true })).toEqual({ orthoSize: 10, isActive: true })
    expect(resolveCameraTypeTransform(type, {})).toEqual({})
    expect(resolveCameraTypeTransform(type, { position: [1, 2, 3] })).toEqual({ position: [1, 2, 3] })
  })

  it('generates a free id for a new name and keeps the CineCamera settings schema', () => {
    const existing = normalizeCameraTypes([{ id: 'camera-my-cam', name: 'My Cam' }])
    expect(newCameraTypeId('My Cam', existing)).toBe('camera-my-cam-2')
    expect(normalizeCameraSettings({ focusMethod: 'tracking', fStop: 1.4, minFStop: 0.5 }, 'CineCamera')).toEqual({
      focusMethod: 'tracking',
      fStop: 1.4,
      minFStop: 0.5,
    })
    expect(normalizeCameraSettings({ focusMethod: 'bogus', focalLength: 50 }, 'CineCamera')).toEqual({ focalLength: 50 })
    expect(normalizeCameraSettings({ fov: 75, isOrthographic: true, focalLength: 50 }, 'Camera')).toEqual({
      fov: 75,
      isOrthographic: true,
    })
  })
})
