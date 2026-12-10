/**
 * 本地 PDF 预览（2026-12-10）：应用自己下载/导出的 PDF 用 Chromium 内置查看器打开。
 *
 * 这里测的是「能不能放行 file://」的白名单——放错一条就等于让渲染层凭一个字符串读本机文件，
 * 所以每个拒绝分支都要有用例（不是 PDF / 文件不在 / 不是自己下载或导出的 / 还没下载完）。
 */
import { describe, expect, it, afterAll, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { migrate } from '../../apps/desktop/src/main/db/migrations'
import { decodeBase64ToBytes, isLocalPdfUrl, isPdfFileName } from '../../packages/shared/src/browser-tools'
import { resolvePdfPreviewSource } from '../../apps/desktop/src/main/browser/pdf-preview'
import { markExportedPdf, resetExportedPdfPaths } from '../../apps/desktop/src/main/browser/recent-exports'

const workDir = mkdtempSync(join(tmpdir(), "shopilot-pdf-preview-"))
const pdfPath = join(workDir, "面单-2026-12-10.pdf")
const txtPath = join(workDir, "note.txt")
writeFileSync(pdfPath, "%PDF-1.4\n% smoke\n")
writeFileSync(txtPath, "hello")

afterAll(() => {
  try { rmSync(workDir, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响结论 */ }
})

function makeDb(): Database.Database {
  const db = new Database(':memory:')
  migrate(db)
  // 下载记录对 stores 有外键；这里只关心路径校验，不去造一家店铺（关掉外键即可）
  db.pragma('foreign_keys = OFF')
  return db
}

function seedDownload(db: Database.Database, overrides: { filePath?: string; fileName?: string; state?: string } = {}): string {
  const id = "dl-" + Math.random().toString(36).slice(2, 8)
  db.prepare(
    "INSERT INTO downloads(id, store_id, page_url, file_name, file_path, size_bytes, state, created_at, completed_at) VALUES(?,?,?,?,?,?,?,?,?)"
  ).run(id, 'store_1', null, overrides.fileName || '面单.pdf', overrides.filePath || pdfPath, 128, overrides.state || 'completed', Date.now(), Date.now())
  return id
}

beforeEach(() => { resetExportedPdfPaths() })

describe('PDF 判据', () => {
  it('只按扩展名认 PDF（大小写不敏感）', () => {
    expect(isPdfFileName('面单.pdf')).toBe(true)
    expect(isPdfFileName('report.PDF')).toBe(true)
    expect(isPdfFileName('report.pdf.exe')).toBe(false)
    expect(isPdfFileName('report')).toBe(false)
    expect(isPdfFileName(undefined)).toBe(false)
  })

  it('本地 PDF 地址只认 file: + .pdf，其它协议一律不算', () => {
    const local = isLocalPdfUrl
    expect(local('file:///D:/docs/a.pdf')).toBe(true)
    expect(local('file:///D:/docs/a%20b.PDF')).toBe(true)
    expect(local('file:///D:/docs/a.txt')).toBe(false)
    expect(local('https://a.example.com/a.pdf')).toBe(false)
    expect(local('about:blank')).toBe(false)
    expect(local(undefined)).toBe(false)
  })

describe('PDF 字节解码', () => {
  it('base64 解出原始字节，并容忍 data: 前缀与脏值', () => {
    const bytes = decodeBase64ToBytes('JVBERi0xLjQ=')
    expect(Array.from(bytes)).toEqual([37, 80, 68, 70, 45, 49, 46, 52])
    expect(Array.from(decodeBase64ToBytes('data:application/pdf;base64,JVBERi0xLjQ='))).toEqual([37, 80, 68, 70, 45, 49, 46, 52])
    expect(decodeBase64ToBytes(undefined).length).toBe(0)
    expect(decodeBase64ToBytes('@@@').length).toBe(0)
  })
})
})

describe('本地 PDF 预览白名单', () => {
  it('下载记录里 completed 的 PDF：允许预览，路径来自记录本身', () => {
    const db = makeDb()
    const id = seedDownload(db)
    const resolved = resolvePdfPreviewSource({ downloadId: id }, db)
    expect(resolved.ok).toBe(true)
    if (resolved.ok) expect(resolved.source.fileName).toBe('面单-2026-12-10.pdf')
    db.close()
  })

  it('还没下载完的记录不能预览（否则查看器只会看到一个半截文件）', () => {
    const db = makeDb()
    const id = seedDownload(db, { state: 'progressing' })
    expect(resolvePdfPreviewSource({ downloadId: id }, db)).toEqual({ ok: false, reason: 'not-ready' })
    db.close()
  })

  it('记录不存在时如实回报 not-found', () => {
    const db = makeDb()
    expect(resolvePdfPreviewSource({ downloadId: 'nope' }, db)).toEqual({ ok: false, reason: 'not-found' })
    db.close()
  })

  it('不在下载记录、也没有导出登记的本地文件：拒绝（否则等于开放读本机任意文件）', () => {
    const db = makeDb()
    expect(resolvePdfPreviewSource({ filePath: pdfPath }, db)).toEqual({ ok: false, reason: 'not-authorized' })
    db.close()
  })

  it('应用刚另存为 PDF 登记过的文件：允许预览', () => {
    const db = makeDb()
    markExportedPdf(pdfPath)
    const resolved = resolvePdfPreviewSource({ filePath: pdfPath }, db)
    expect(resolved.ok).toBe(true)
    db.close()
  })

  it('下载记录里的路径即使没有导出登记也允许（下载即授权）', () => {
    const db = makeDb()
    seedDownload(db)
    expect(resolvePdfPreviewSource({ filePath: pdfPath }, db).ok).toBe(true)
    db.close()
  })

  it('非 PDF 与已消失的文件分别回报 not-pdf / missing', () => {
    const db = makeDb()
    expect(resolvePdfPreviewSource({ filePath: txtPath }, db)).toEqual({ ok: false, reason: 'not-pdf' })
    markExportedPdf(txtPath)
    expect(resolvePdfPreviewSource({ filePath: txtPath }, db)).toEqual({ ok: false, reason: 'not-pdf' })
    const gone = join(workDir, 'gone.pdf')
    markExportedPdf(gone)
    expect(resolvePdfPreviewSource({ filePath: gone }, db)).toEqual({ ok: false, reason: 'missing' })
    db.close()
  })

  it('导出登记有上限：超过 50 条先淘汰最旧的', () => {
    const db = makeDb()
    mkdirSync(join(workDir, 'many'), { recursive: true })
    let first = ""
    for (let i = 0; i < 51; i++) {
      const file = join(workDir, "many", "f" + i + ".pdf")
      writeFileSync(file, "%PDF-1.4\n")
      if (i === 0) first = file
      markExportedPdf(file)
    }
    expect(resolvePdfPreviewSource({ filePath: first }, db)).toEqual({ ok: false, reason: 'not-authorized' })
    db.close()
  })
})
