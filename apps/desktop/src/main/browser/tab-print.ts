/**
 * 标签页打印 / 另存为 PDF（2026-12-10）。
 *
 * 为什么单独一个模块：`window-browser-core.ts` 已经 1500+ 行，而这两件事都需要 Electron 的
 * `webContents.print / printToPDF` 加系统保存对话框；放在 core 里既难读，也会让 core 反向
 * 依赖 UI 层的东西。本模块**只依赖 window-state**（取 guest WebContents），因此 core 可以
 * 安全地 import 它来挂右键菜单动作，不产生循环依赖。
 *
 * 两条路都只作用于「用户正在看的那个标签页的 guest」，不动其它标签、不改页面状态：
 *   · 打印：走 Electron 的系统打印对话框（用户可自选打印机/页数），与 Chrome 的 Ctrl+P 一致；
 *   · 另存为 PDF：`printToPDF` 生成字节，再由主进程写盘——渲染层拿不到也写不了文件，
 *     保存成功与否必须由真正写文件的一侧回报（与截图 `browser:capture` 同一原则）。
 */
import { app, BrowserWindow, dialog } from 'electron'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { pdfFileName } from '@shared/browser-tools'
import { logMain } from '../services/logger'
import { getTabWebContents } from './window-state'
import { markExportedPdf } from './recent-exports'

export interface PrintTabResult {
  /** 是否已把打印请求交给系统（true 表示对话框已发起，不代表用户真的打印了） */
  requested: boolean
  /** 失败原因码；requested=false 时才有值 */
  reason: string | null
}

/** 打印当前标签页：走系统打印对话框；不阻塞 IPC（用户可能把对话框开很久）。 */
export function printTab(storeId: string, tabId: string): PrintTabResult {
  const wc = getTabWebContents(storeId, tabId)
  if (!wc) return { requested: false, reason: 'BROWSER_NOT_READY' }
  try {
    wc.print({ printBackground: true, silent: false }, (success, failureReason) => {
      // 回调在「用户取消 / 没有打印机 / 真的打完」时才触发；取消不算错误，只留痕不打扰用户
      if (!success) logMain('info', `[browser:print] 打印未完成 store=${storeId} tab=${tabId} reason=${String(failureReason || '').slice(0, 160)}`)
    })
    return { requested: true, reason: null }
  } catch (error) {
    return { requested: false, reason: String((error as Error)?.message || error).slice(0, 160) }
  }
}

export interface SaveTabPdfResult {
  canceled: boolean
  path?: string
  bytes?: number
}

/**
 * 另存为 PDF。filePath 缺省时弹保存对话框（默认 `文档/<页面标题>-YYYY-MM-DD.pdf`）。
 * 用户取消返回 `{ canceled: true }`，不写任何文件；写盘失败原样抛出，由 IPC 层转错误码。
 */
/**
 * 从任意 WebContents 导出 PDF（标签页与独立窗口共用）：缺省时弹保存对话框，
 * 默认文件名用页面标题 + 当天日期；写完返回真实路径与字节数（取消返回 canceled）。
 */
export async function savePdfFromWebContents(wc: Electron.WebContents, filePath?: string): Promise<SaveTabPdfResult> {
  let target = String(filePath || '').trim()
  if (!target) {
    let title = ''
    try { title = wc.getTitle() } catch { /* 页面已销毁时用默认名 */ }
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    const res = await dialog.showSaveDialog(win, {
      title: '另存为 PDF',
      defaultPath: join(app.getPath('documents'), pdfFileName(title)),
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
    })
    if (res.canceled || !res.filePath) return { canceled: true }
    target = res.filePath
  }
  if (!/\.pdf$/i.test(target)) target += '.pdf'
  // preferCSSPageSize：平台报表页常用 @page 指定纸张与边距，优先听页面的，避免被 A4 硬切。
  const pdf = await wc.printToPDF({ printBackground: true, preferCSSPageSize: true })
  await writeFile(target, pdf)
  markExportedPdf(target)
  logMain('info', `[browser:savePdf] 已导出 path=${target} bytes=${pdf.length}`)
  return { canceled: false, path: target, bytes: pdf.length }
}

/** 标签页版本：只接受主进程已知的 storeId/tabId（渲染层传进来的 id 不会直接落到 wc 上） */
export async function saveTabPdf(storeId: string, tabId: string, filePath?: string): Promise<SaveTabPdfResult> {
  const wc = getTabWebContents(storeId, tabId)
  if (!wc) throw new Error('BROWSER_NOT_READY')
  return savePdfFromWebContents(wc, filePath)
}
