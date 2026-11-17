import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * 罗盘带货视频下载器 2.9.2 的接线守卫（2026-11-17）。
 *
 * 这批改动跨扩展内容脚本 / Service Worker / 主进程 session 三处，少接一处不会编译失败，
 * 只会在真实下载时表现为「弹了文件夹框但没落盘」「后台队列静默中断」或「取消后仍报完成」。
 * 2.9.2 另把详情「批量复制」从 20 条一批改成一次复制全部，守卫写在文件末尾。
 * 只扫源码文本，不启动 Electron。
 */
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const content = read('assets/browser-extensions/luopan-downloader/content.js')
const background = read('assets/browser-extensions/luopan-downloader/background.js')
const manifest = JSON.parse(read('assets/browser-extensions/luopan-downloader/manifest.json'))
const session = read('apps/desktop/src/main/browser/session-manager.ts')

describe('罗盘下载器：先选目录再下载', () => {
  it('版本已升到 2.9.2', () => {
    expect(manifest.version).toBe('2.9.2')
  })

  it('内容脚本用 marker 触发保存目录，取消则整批不下载', () => {
    expect(content).toContain('__shopilot_pick_video_folder__.mp4')
    expect(content).toContain('triggerVideoFolderMarker')
    expect(content).toContain('ensureVideoFolder(btn)')
    expect(content).toContain("result === 'cancel'")
    expect(content).toContain('本批视频不会下载')
  })

  it('主进程同步选择目录，并用事件把 ok/cancel 回传页面', () => {
    expect(session).toContain("const VIDEO_SAVE_FOLDER_MARKER = '__shopilot_pick_video_folder__.mp4'")
    expect(session).toContain("notifyVideoSaveResult(webContents, 'ok')")
    expect(session).toContain("notifyVideoSaveResult(webContents, 'cancel')")
    expect(session).toContain('__lp_video_save_result')
    expect(session).toContain('SHOPILOT_TEST_VIDEO_SAVE_DIR')
    expect(session).toContain('SHOPILOT_TEST_VIDEO_SAVE_CANCEL')
  })

  it('blob 视频不 preventDefault 重发，而是 setSavePath 后原样落盘', () => {
    expect(session).toContain("if (itemUrl.startsWith('blob:'))")
    expect(session).toContain('saveBlobVideo(item')
    expect(session).toContain('targetItem.setSavePath(target)')
    expect(session).toContain('recordDownload(storeId, fileName, target, pageUrl)')
  })
})

describe('罗盘下载器 2.9.1：后台队列可靠性与进度', () => {
  it('Service Worker 保活，长队列不被回收', () => {
    expect(content).toContain("chrome.runtime.connect({ name: 'lp-keepalive' })")
    expect(background).toContain("port.name !== 'lp-keepalive'")
  })

  it('5xx/429/网络错误重试，403/404 立即失败', () => {
    expect(background).toContain('async function fetchVideo')
    expect(background).toContain('status >= 500 || status === 429')
    expect(background).toContain('attempt >= 2')
    expect(background).toContain('HTTP \' + status')
  })

  it('每个任务把终态回传页面，界面显示真实进度/失败', () => {
    expect(background).toContain('function notifyJob')
    expect(background).toContain("type: 'LP_JOB'")
    expect(content).toContain("msg.type === 'LP_JOB'")
    expect(content).toContain('下载 ${processed}/${dlState.total}')
    expect(content).toContain('失败 ${dlState.failed}')
    expect(content).toContain('后台下载任务已断开')
  })

  it('终态丢失有兜底：去重 + 静默超时放弃跟踪，且不谎报完成', () => {
    expect(content).toContain('dlState.jobs.has(jobId)')
    expect(content).toContain('function watchDownloadSilence')
    expect(content).toContain('setInterval(watchDownloadSilence, 5000)')
    expect(content).toContain('已停止跟踪')
  })

  it('榜单重启有上限：签名口径不一致时不会每 1.8 秒重启一次', () => {
    expect(content).toContain('RANK_RESTART_MAX')
    expect(content).toContain('RANK_RESTART_WINDOW_MS')
    expect(content).toContain('已暂停重拉')
  })

  it('榜单签名两侧同源：只用页面参数比，不把 DEFAULT_CFG / 补出来的日期算成筛选变化', () => {
    expect(content).toContain('rankPageSig')
    // 旧变量与「合并后签名」的写法必须消失，否则口径又会被混用
    expect(content).not.toContain('rankSig')
    expect(content).toMatch(/if \(sig !== rankPageSig\)/)
    expect(content).toMatch(/if \(sig === rankPageSig\) return/)
    // 记录签名处必须取最新页面请求参数，而不是 rankBaseParams()
    expect(content).toMatch(/rankPageSig = pageP && Object\.keys\(pageP\)\.length \? paramsSignature\(pageP\) : ''/)
  })
})

describe('罗盘下载器 2.9.2：批量复制一次复制全部', () => {
  it('不再按 20 条一批 / 不再用按钮游标推进', () => {
    expect(content).not.toContain('DETAIL_COPY_BATCH')
    expect(content).not.toContain('__lpCursor')
    expect(content).not.toContain('再点下一批')
  })

  it('按整张详情表去重后统一占位，命中缓存的直接复用', () => {
    expect(content).toMatch(/for \(const v of detailVideos\)/)
    expect(content).toMatch(/const slots = new Array\(items\.length\)/)
    expect(content).toContain('idCache.get(videoDedupeKey(v))')
  })

  it('换链有节流、瞬态重试与限流熔断，配额用尽如实报未解析条数', () => {
    expect(content).toContain('RESOLVE_GAP_MS')
    expect(content).toContain('RESOLVE_RETRY_DELAYS')
    expect(content).toContain('RESOLVE_RATE_LIMIT_ABORT')
    expect(content).toMatch(/rateLimitStreak >= RESOLVE_RATE_LIMIT_ABORT/)
    // 每日预览上限（st=100011）是硬配额：不重试、连续命中就停，并如实报未解析
    expect(content).toContain('今日可预览视频数量已达上限')
    expect(content).toContain('100011')
    // remaining_cnt 不能当硬闸：实测为 0 时换链仍成功，旧逻辑会白白放弃剩余条目
    expect(content).not.toMatch(/remainingCnt <= 0/)
    expect(content).toContain('条未解析')
  })

  it('videoId 缓存按内容键跨页面持久化（每日配额下第二天能接着补）', () => {
    expect(content).toContain('lpIdCache')
    expect(content).toContain('ID_CACHE_MAX')
    expect(content).toContain('saveIdCache()')
    expect(content).toContain('lpLastCopyStats')
    // ref 是请求级引用键，不能拿来当缓存键
    expect(content).not.toContain('refCache')
  })

  it('切竞品会作废旧复制任务，旧结果不写剪贴板', () => {
    expect(content).toContain('detailCopyRun++')
    expect(content).toMatch(/const stopped = function \(\) \{ return myRun !== detailCopyRun \|\| ownerRun !== detailRun; \}/)
    expect(content).toContain('if (stopped()) return;')
  })
})
