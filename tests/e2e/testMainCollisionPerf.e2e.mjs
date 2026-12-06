// E2E: Verify no freeze or FPS drop (60 -> 8 FPS) when the Fox touches a Spirit Bloom
// in the `Test` project's `scenes/Main.lscene`.
//
// Needs the Vite dev server (`npm run dev`) and a built main process (`npm run build:electron`):
//   npm run test:e2e:test-main
import { _electron as electron } from 'playwright'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const repo = process.cwd()
const projectPath = process.env.LINDEN_TEST_PROJECT || path.join(os.homedir(), 'Documents', 'Linden Projects', 'Test')
if (!fs.existsSync(path.join(projectPath, 'project.linden.json'))) {
  console.error(`FAIL Test project not found at: ${projectPath}`)
  process.exit(1)
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'linden-test-main-e2e-'))
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const app = await electron.launch({
  args: [path.join(repo, 'dist-electron/main.cjs'), `--user-data-dir=${path.join(work, 'userData')}`],
  cwd: repo,
})

let page = null
for (let i = 0; i < 100 && !page; i++) {
  page = app.windows().find((w) => w.url().startsWith('http://localhost:5173')) ?? null
  if (!page) await new Promise((r) => setTimeout(r, 200))
}
if (!page) throw new Error('editor window not found')

page.on('console', (m) => {
  if (m.type() === 'error' && !/Autofill/.test(m.text())) {
    console.log('  [renderer error]', m.text().slice(0, 200))
  }
})

await page.waitForFunction(() => !!window.electronAPI, null, { timeout: 30000 })

const bindStore = () =>
  page.evaluate(async () => {
    const url = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => n.includes('/editor/store/editorStore.ts'))
    window.__store = (await import(url)).useEditorStore
  })

const gameFrame = async () => {
  for (let i = 0; i < 120; i++) {
    const f = page.frames().find((fr) => fr.url().startsWith('linden-game://'))
    if (f) {
      try {
        await f.waitForFunction(
          () => !!document.querySelector('#linden-ui-root > div')?.shadowRoot?.querySelector('#bloom-count')?.textContent,
          null,
          { timeout: 20000 }
        )
        return f
      } catch {
        // frame replaced on reload; retry
      }
    }
    await page.waitForTimeout(200)
  }
  throw new Error('game frame not ready')
}

const summarize = (arr) => {
  if (!arr.length) return { count: 0, avgMs: 0, maxMs: 0, p95Ms: 0, fps: 0 }
  const sorted = [...arr].sort((a, b) => a - b)
  const avgMs = arr.reduce((a, b) => a + b, 0) / arr.length
  const maxMs = sorted[sorted.length - 1]
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
  return {
    count: arr.length,
    avgMs: +avgMs.toFixed(1),
    maxMs: +maxMs.toFixed(1),
    p95Ms: +p95Ms.toFixed(1),
    fps: avgMs > 0 ? +(1000 / avgMs).toFixed(1) : 0,
  }
}

try {
  const projectName = path.basename(projectPath)
  await page.evaluate(
    (p) => window.electronAPI.addRecentProject({ name: p.split('/').pop(), path: p, lastOpened: Date.now() }),
    projectPath
  )
  await page.reload()
  await page.waitForFunction(() => !!window.electronAPI)
  await page.waitForTimeout(1500)
  await bindStore()
  await page.getByText(projectName, { exact: true }).first().click()
  await page.waitForFunction((p) => window.__store.getState().projectPath === p, projectPath, { timeout: 15000 })
  await page.waitForTimeout(1000)

  await page.evaluate(() => window.__store.getState().startPlay())
  const frame = await gameFrame()
  await page.waitForTimeout(1000)

  // Focus game iframe and exit pointer lock if triggered
  const iframe = page.locator('iframe[title="Game"]')
  await iframe.click({ position: { x: 40, y: 200 } })
  await page.keyboard.press('Escape')
  await iframe.focus()

  // Install rAF frame-delta probe inside the game frame
  await frame.evaluate(() => {
    window.__perfProbe = { frames: [], marks: {}, active: true }
    let last = 0
    const tick = (now) => {
      if (!window.__perfProbe?.active) return
      if (last) window.__perfProbe.frames.push(now - last)
      last = now
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })

  // Baseline (~1.5s idle)
  await page.waitForTimeout(1500)
  const baseIdx = await frame.evaluate(() => {
    window.__perfProbe.marks.walkStart = window.__perfProbe.frames.length
    return window.__perfProbe.marks.walkStart
  })

  // Walk forward (KeyW) from [0, 0.06, 14] into bloom_1 at [0, 0, 6]
  await page.keyboard.down('KeyW')
  let collected = false
  let collectIdx = -1
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(100)
    const countText = await frame.evaluate(
      () => document.querySelector('#linden-ui-root > div')?.shadowRoot?.querySelector('#bloom-count')?.textContent?.trim() ?? ''
    )
    if (countText.startsWith('1 /') || parseInt(countText, 10) >= 1) {
      collected = true
      collectIdx = await frame.evaluate(() => {
        window.__perfProbe.marks.collected = window.__perfProbe.frames.length
        return window.__perfProbe.marks.collected
      })
      break
    }
  }
  await page.keyboard.up('KeyW')

  // Measure ~2s after collision
  await page.waitForTimeout(2000)

  const perf = await frame.evaluate(() => {
    window.__perfProbe.active = false
    return { frames: window.__perfProbe.frames, marks: window.__perfProbe.marks }
  })
  const renderer = await page.evaluate(() => document.body.innerText.match(/(WebGPU|WebGL2?)/i)?.[0] ?? '?')

  const baseline = summarize(perf.frames.slice(5, baseIdx))
  const aroundStart = Math.max(0, (collectIdx >= 0 ? collectIdx : baseIdx) - 5)
  const aroundEnd = Math.min(perf.frames.length, (collectIdx >= 0 ? collectIdx : perf.frames.length) + 30)
  const aroundCollision = summarize(perf.frames.slice(aroundStart, aroundEnd))
  const postCollision = summarize(perf.frames.slice(collectIdx >= 0 ? collectIdx : baseIdx))

  console.log(JSON.stringify({ renderer, baseline, aroundCollision, postCollision }, null, 2))

  check('Fox collects Spirit Bloom on Main scene', collected, `collectIdx=${collectIdx}`)
  check(
    'No freeze on flower collision (max frame < 150ms)',
    aroundCollision.maxMs > 0 && aroundCollision.maxMs < 150,
    `maxMs=${aroundCollision.maxMs}`
  )
  check(
    'No sustained FPS drop after collision (fps >= 30, p95 < 50ms)',
    postCollision.fps >= 30 && postCollision.p95Ms < 50,
    `fps=${postCollision.fps} p95Ms=${postCollision.p95Ms}`
  )

  await page.evaluate(() => window.__store.getState().stopPlay?.())
} finally {
  await app.close()
  fs.rmSync(work, { recursive: true, force: true })
}

const failed = results.filter((r) => !r.ok)
if (failed.length > 0) {
  console.error(`\n${failed.length} check(s) failed`)
  process.exit(1)
}
console.log(`\nAll ${results.length} checks passed`)
