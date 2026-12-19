import { describe, it, expect, beforeEach } from 'vitest'
import {
  generateProjectConfig,
  generateTemplateScene,
  PROJECT_TEMPLATES,
} from '../../editor/project/projectTemplates'
import {
  createNewProject,
  fetchRecentProjects,
  saveRecentProject,
  removeRecentProjectEntry,
  clearRecentProjectsList,
} from '../../editor/project/projectIO'
import { useEditorStore } from '../../editor/store/editorStore'
import { CineCamera } from '../../engine/renderer/Components'

describe('Project System (Spec §4 & §5.1)', () => {
  beforeEach(async () => {
    // Reset store state
    useEditorStore.getState().closeProject()
    await clearRecentProjectsList()
  })

  it('generates 5 project templates with valid schema', () => {
    expect(PROJECT_TEMPLATES.length).toBe(5)
    expect(PROJECT_TEMPLATES.find((t) => t.id === 'html-threejs')?.category).toBe('HTML')

    const templates = ['empty-3d', 'empty-2d', '2d-platformer', '3d-fps'] as const
    for (const t of templates) {
      const scene = generateTemplateScene(t, 'Main')
      expect(scene.format).toBe('linden-scene')
      expect(scene.version).toBe(2)
      expect(scene.name).toBe('Main')
      expect(Array.isArray(scene.entities)).toBe(true)
      expect(scene.entities.length).toBeGreaterThan(0)
    }
  })

  it('uses a UE-style CineCamera on every camera in generated projects', () => {
    const cases = [
      { template: 'empty-3d', cameraName: 'Main Camera', fov: 60, orthographic: false },
      { template: 'empty-2d', cameraName: 'Main Camera 2D', fov: null, orthographic: true },
      { template: '3d-fps', cameraName: 'Head Camera', fov: 75, orthographic: false },
    ] as const

    for (const item of cases) {
      const scene = generateTemplateScene(item.template, 'Main')
      const cameraEntity = scene.entities.find((e: any) => e.name === item.cameraName)
      expect(cameraEntity, `${item.template} camera`).toBeTruthy()

      // No template should still ship the FOV-only Camera component
      expect(scene.entities.some((e: any) => e.components.some((c: any) => c.type === 'Camera'))).toBe(false)
      const data = cameraEntity.components.find((c: any) => c.type === 'CineCamera')?.data
      expect(data, `${item.template} CineCamera data`).toBeTruthy()

      const camera = Object.assign(new CineCamera(), data)
      if (item.orthographic) {
        expect(camera.isOrthographic).toBe(true)
        expect(camera.orthoSize).toBe(5)
      } else {
        // Filmback + lens reproduce the legacy vertical framing at 16:9
        expect(camera.getEffectiveFov(16 / 9)).toBeCloseTo(item.fov!, 0)
      }
    }
  })

  it('rejects invalid project names with clear error messages', async () => {
    const resEmpty = await createNewProject({
      name: '   ',
      location: '/tmp',
      template: 'empty-3d',
      renderer: 'webgpu',
    })
    expect(resEmpty.status).toBe('error')
    expect(resEmpty.message).toContain('empty')

    const resInvalid = await createNewProject({
      name: 'Game/Invalid:Name?',
      location: '/tmp',
      template: 'empty-3d',
      renderer: 'webgpu',
    })
    expect(resInvalid.status).toBe('error')
    expect(resInvalid.message).toContain('invalid characters')
  })

  it('creates project config with export presets for multi-platform', () => {
    const config = generateProjectConfig('MyAdventure', 'webgpu')
    expect(config.name).toBe('MyAdventure')
    expect(config.exportPresets).toBeDefined()
    expect(config.exportPresets?.length).toBeGreaterThanOrEqual(6)

    const platforms = config.exportPresets?.map((p) => p.platform)
    expect(platforms).toContain('windows')
    expect(platforms).toContain('macos')
    expect(platforms).toContain('linux')
    expect(platforms).toContain('web')
    expect(platforms).toContain('android')
    expect(platforms).toContain('ios')
  })

  it('maintains a maximum of 10 recent projects in LIFO order', async () => {
    for (let i = 1; i <= 15; i++) {
      await saveRecentProject({
        name: `Project ${i}`,
        path: `/path/to/proj_${i}`,
        lastOpened: i * 1000,
        exists: true,
      })
    }

    const recents = await fetchRecentProjects()
    expect(recents.length).toBe(10)
    // Most recent (Project 15) must be first
    expect(recents[0].name).toBe('Project 15')
    expect(recents[9].name).toBe('Project 6')

    // Remove entry
    await removeRecentProjectEntry('/path/to/proj_15')
    const afterRemoval = await fetchRecentProjects()
    expect(afterRemoval.length).toBe(9)
    expect(afterRemoval[0].name).toBe('Project 14')

    // Clear
    await clearRecentProjectsList()
    const cleared = await fetchRecentProjects()
    expect(cleared.length).toBe(0)
  })

  it('updates editor store project state on setProject and closeProject', () => {
    const store = useEditorStore.getState()
    expect(store.isProjectOpen).toBe(false)

    store.setProject('/Users/dev/MyGame', { tags: ['CustomTag'] }, 'MyGame')
    const updated = useEditorStore.getState()
    expect(updated.isProjectOpen).toBe(true)
    expect(updated.projectName).toBe('MyGame')
    expect(updated.projectPath).toBe('/Users/dev/MyGame')
    expect(updated.projectSettings.tags).toContain('CustomTag')

    store.closeProject()
    const closed = useEditorStore.getState()
    expect(closed.isProjectOpen).toBe(false)
    expect(closed.projectPath).toBeNull()
  })
})
