/**
 * 本地 PDF 预览（2026-12-10）：把"应用自己下载/导出过的 PDF"交给渲染层，用 pdfjs 自渲染。
 *
 * 为什么不交给 Chromium 的内置查看器：本应用绑定的 Electron 运行时里 PDF 插件不可用——
 * 最小窗口（plugins: true + 正常 Content-Type/Range）实测 navigator.pdfViewerEnabled=true、
 * plugins=5，但查看器页面始终 embeds=0、body 高度 0，标签页只显示一块灰底。
 * 依赖运行时的"有没有 PDF 插件"不可控，所以改成应用自己渲染：pdfjs 读字节 → canvas 出图。
 *
 * 为什么要一整条白名单：渲染层能读文件字节就等于能读本机任意文件，
 * 这里只认两类来源——
 *   · downloads 表里 completed 的 .pdf 记录（用户自己下载的）；
 *   · 本进程内 markExportedPdf 登记过的导出文件（应用刚写出来的）。
 */
import { existsSync, readFileSync, statSync } from 'fs'
import { basename, resolve } from 'path'
import type Database from 'better-sqlite3'
import { isPdfFileName } from '@shared/browser-tools'
import { getDatabase } from '../db/database'
import { logMain } from '../services/logger'
import { isExportedPdf } from './recent-exports'

/**
 * 单次预览的体积上限：字节要走 IPC（base64 再膨胀 1/3），
 * 太大既卡主进程也卡渲染层。超过就请用户用系统阅读器打开。
 */
export const MAX_PDF_PREVIEW_BYTES = 48 * 1024 * 1024

export interface PdfPreviewSource { filePath: string; fileName: string }

export type PdfPreviewResolution =
  | { ok: true; source: PdfPreviewSource }
  | { ok: false; reason: string }

function isRegularFile(filePath: string): boolean {
  try { return existsSync(filePath) && statSync(filePath).isFile() } catch { return false }
}

/**
 * 解析要预览的 PDF：downloadId 优先（下载记录是权威路径），否则用 filePath。
 *
 * 返回原因码而不是抛异常：调用方要把"文件被删了/不是 PDF/记录还没完成"如实告诉用户，
 * 而不是统一一个"预览失败"。
 */
export function resolvePdfPreviewSource(
  input: { downloadId?: string; filePath?: string },
  db: Database.Database = getDatabase()
): PdfPreviewResolution {
  const downloadId = String(input.downloadId || '').trim()
  let candidate = String(input.filePath || '').trim()
  if (downloadId) {
    const row = db
      .prepare('SELECT file_path, file_name, state FROM downloads WHERE id = ?')
      .get(downloadId) as { file_path?: string; file_name?: string; state?: string } | undefined
    if (!row || !row.file_path) return { ok: false, reason: 'not-found' }
    if (row.state !== 'completed') return { ok: false, reason: 'not-ready' }
    candidate = String(row.file_path)
  }
  if (!candidate) return { ok: false, reason: 'not-found' }
  const absolute = resolve(candidate)
  if (!isPdfFileName(absolute)) return { ok: false, reason: 'not-pdf' }
  if (!isRegularFile(absolute)) return { ok: false, reason: 'missing' }
  // 可信来源校验：下载记录里的路径，或本进程内刚导出的路径
  if (!downloadId && !isExportedPdf(absolute)) {
    const known = db
      .prepare('SELECT 1 AS hit FROM downloads WHERE file_path = ? LIMIT 1')
      .get(absolute) as { hit?: number } | undefined
    if (!known?.hit) return { ok: false, reason: 'not-authorized' }
  }
  return { ok: true, source: { filePath: absolute, fileName: basename(absolute) } }
}

export interface PdfPreviewPayload {
  fileName: string
  filePath: string
  size: number
  /** base64 的 PDF 原始字节（pdfjs 用 Uint8Array 消费，不解析文件系统） */
  data: string
}

/**
 * 读出要预览的 PDF 字节（白名单校验 + 体积上限）。
 *
 * 失败用 `PDF_PREVIEW_INVALID: <reason>` 抛：handler 按原因码翻成人话，
 * 不把"文件被删了"和"没权限读"混成同一句失败。
 */
export function readPdfPreview(
  input: { storeId: string; downloadId?: string; filePath?: string },
  db: Database.Database = getDatabase()
): PdfPreviewPayload {
  const resolved = resolvePdfPreviewSource(input, db)
  if (!resolved.ok) throw new Error('PDF_PREVIEW_INVALID: ' + resolved.reason)
  const { source } = resolved
  const size = statSync(source.filePath).size
  if (size > MAX_PDF_PREVIEW_BYTES) throw new Error('PDF_PREVIEW_INVALID: too-large')
  const data = readFileSync(source.filePath).toString('base64')
  logMain('info', `[pdf-preview] read store=${input.storeId} file=${source.filePath} bytes=${size}`)
  return { fileName: source.fileName, filePath: source.filePath, size, data }
}
