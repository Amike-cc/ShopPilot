/**
 * Chrome 布局预览截图（design/chrome-ui/preview.html）
 *
 * 用本机安装的 Chrome 无头渲染，避免引入 Playwright 浏览器下载。
 * 运行：node tools/design/shot-chrome-preview.mjs
 */
import { chromium } from 'playwright'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const HTML = join(ROOT, 'design', 'chrome-ui', 'preview.html')
const OUT = join(ROOT, 'design', 'chrome-ui')

const chromeCandidates = [
  process.env.SHOPILOT_PREVIEW_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean)

const executablePath = chromeCandidates.find(candidate => existsSync(candidate))
if (!executablePath) throw new Error('找不到 Chrome/Edge，可设 SHOPILOT_PREVIEW_CHROME 指定可执行文件')

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch({ executablePath, headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  const shots = [
    { name: 'chrome-layout-store.png', query: 'view=store&shot=1' },
    { name: 'chrome-layout-overview.png', query: 'view=overview&shot=1' },
    { name: 'chrome-layout-with-rail.png', query: 'view=store&rail=1&shot=1' },
    { name: 'chrome-layout-newtab.png', query: 'view=newtab&shot=1' },
    { name: 'chrome-layout-panel.png', query: 'view=store&panel=1&shot=1' },
    { name: 'chrome-layout-dark.png', query: 'view=store&panel=1&theme=dark&shot=1' }
  ]
  for (const shot of shots) {
    await page.goto(`${pathToFileURL(HTML).href}?${shot.query}`, { waitUntil: 'load' })
    await page.waitForTimeout(120)
    await page.screenshot({ path: join(OUT, shot.name) })
    console.log('saved', shot.name)
  }
} finally {
  await browser.close()
}
