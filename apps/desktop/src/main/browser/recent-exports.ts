/**
 * 本进程内由应用自己"另存为 PDF"导出的绝对路径。
 *
 * 为什么需要它：本地 PDF 预览要放行 file://，而放行必须有一个可信来源——不能让渲染层
 * 递来一个路径就打开本机任意 PDF。这里只记应用自己刚写出来的文件；进程重启即清空，
 * 属于预期行为（重启后请从下载记录里预览）。
 */
const exportedPdfPaths = new Set<string>()

/** 上限：只用于"刚导出马上预览"，没有长期价值，超出先丢最旧的 */
const MAX_EXPORTED_PDF_PATHS = 50

export function markExportedPdf(filePath: string): void {
  const key = String(filePath ?? '').trim()
  if (!key) return
  exportedPdfPaths.add(key)
  if (exportedPdfPaths.size <= MAX_EXPORTED_PDF_PATHS) return
  const oldest = exportedPdfPaths.values().next().value
  if (oldest) exportedPdfPaths.delete(oldest)
}

export function isExportedPdf(filePath: string): boolean {
  return exportedPdfPaths.has(String(filePath ?? '').trim())
}

/** 仅测试用：清空登记表，避免用例之间互相污染 */
export function resetExportedPdfPaths(): void {
  exportedPdfPaths.clear()
}
