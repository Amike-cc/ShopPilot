# Acceptance pipeline: acceptance-dist -> unit tests -> update chain -> M1/M2/M3/sec/M4 -> manifest
# NOTE: from 2026-10-19 the suites need an ACCEPTANCE build (test hooks compiled in);
# `pnpm dist` is a production build and deliberately disables them (docs/ACCEPTANCE_HOOKS.md).
# Usage: powershell -ExecutionPolicy Bypass -File tools\acceptance\run-acceptance.ps1
# NOTE: ASCII-only on purpose - Windows PowerShell 5.1 parses BOM-less UTF-8 as ANSI.
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $repoRoot
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}
# Electron-based acceptance steps must not inherit ELECTRON_RUN_AS_NODE from the host
# (DSH/Electron parents export it; the app would degrade to plain Node and exit 9 before CDP opens).
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$results = [ordered]@{}

function Kill-ShopPilot {
  # Stop-Process 只结束主 PID，Chromium 的 GPU/renderer 子进程可能继续持有
  # exe 或 userData 锁，导致下一套验收连到旧端口或把自定义任务卡在旧页面。
  # 只匹配本工作区构建出来的进程，再按进程树结束，避免触碰用户的其他实例。
  $rootPrefix = ($repoRoot -replace '\\', '/')
  $targets = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $name = [string]$_.Name
    $exe = ([string]$_.ExecutablePath -replace '\\', '/')
    $cmd = ([string]$_.CommandLine -replace '\\', '/')
    ($name -eq 'ShopPilot.exe' -or $name -eq 'electron.exe') -and
      (($exe -like "$rootPrefix/release/*") -or ($cmd -like "*$rootPrefix*") -or ($cmd -like '*electron-vite*'))
  }
  foreach ($p in $targets) {
    try { & taskkill.exe /PID $p.ProcessId /T /F 2>$null | Out-Null } catch {}
  }
  for ($i = 0; $i -lt 40; $i++) {
    $alive = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
      $name = [string]$_.Name
      $exe = ([string]$_.ExecutablePath -replace '\\', '/')
      $cmd = ([string]$_.CommandLine -replace '\\', '/')
      ($name -eq 'ShopPilot.exe' -or $name -eq 'electron.exe') -and
        (($exe -like "$rootPrefix/release/*") -or ($cmd -like "*$rootPrefix*") -or ($cmd -like '*electron-vite*'))
    }
    if (-not $alive) { break }
    # Chromium 子进程有时脱离 Electron 的 Windows 进程树；只杀首个 PID
    # 会留下 renderer/GPU 继续锁住 win-unpacked。每轮对当前快照逐 PID
    # 强制结束，直到工作区进程确实清空，再进入下一套件。
    foreach ($p in @($alive)) {
      try { & taskkill.exe /PID $p.ProcessId /F 2>$null | Out-Null } catch {}
    }
    Start-Sleep -Milliseconds 250
  }
  Start-Sleep -Milliseconds 500
}

function Run-Step($name, $cmd) {
  Write-Host ""
  Write-Host "===== STEP: $name ====="
  Kill-ShopPilot
  & cmd /c "$cmd 2>&1" | ForEach-Object { Write-Host $_ }
  $code = $LASTEXITCODE
  $results[$name] = $code
  Write-Host "===== STEP ${name} EXIT=${code} ====="
}

Run-Step 'dist-acceptance' 'pnpm.cmd run dist:acceptance'
if ($results['dist-acceptance'] -ne 0) { Write-Host 'DIST_FAILED - abort (suites need packaged output)'; exit 1 }
if (-not (Test-Path 'release\latest.yml')) { Write-Host 'LATEST_YML_MISSING - abort (publish config not effective)'; exit 1 }
Write-Host 'latest.yml OK:'
Get-Content 'release\latest.yml' | ForEach-Object { Write-Host "  $_" }

Run-Step 'vitest' 'pnpm.cmd exec vitest run'
if ($results['vitest'] -ne 0) { Write-Host 'VITEST_FAILED - abort'; exit 1 }

Run-Step 'update-runner' 'node tools/release/update-runner.js'
# 2026-11-30 Chrome 改版：m1/m3/sec 依赖的左侧栏、右栏收起/展开、旧 appbar 已从产品移除，
# 228 条断言不再对应任何真实 UI。旧脚本保留作历史归档，但不再作为本版证据；
# 新外壳（标签栏/工具栏/书签栏/店铺 chip/应用页签/omnibox/AI 面板）由 chrome-shell 覆盖。
Run-Step 'chrome-shell' 'node tools/acceptance/chrome-shell-cdp-verify.js'
# 浏览器核心交互：查找 / 下载浮层 / 标签保活 / 无缩放；扩展开关依赖同一外壳。
Run-Step 'browser-tools' 'node tools/acceptance/browser-tools-cdp-verify.js'
Run-Step 'm2-stage1' 'node tools/acceptance/m2-runner.js stage1'
Run-Step 'm2-stage2' 'node tools/acceptance/m2-runner.js stage2'
# Tab batch close + pin/drag-reorder + in-page key forwarding + internal-tab lifecycle over CDP:
# 43 assertions, ports 9380/9381 (override with SHOPILOT_TABS_CDP_PORT / SHOPILOT_TABS_SITE_PORT).
# The script kills its own process tree only.
Run-Step 'tabs-batch-close' 'node tools/acceptance/tabs-batch-close-cdp-verify.js'
# 店铺环境：添加店铺与编辑店铺两处都必须能配 UA/时区/屏幕/代理（0.9.55）。
Run-Step 'store-environment' 'node tools/acceptance/store-environment-cdp-verify.js'
# 严格隔离：代理出口唯一、指纹不可重复、跨店复制拒绝（0.9.56）。
Run-Step 'store-isolation' 'node tools/acceptance/store-isolation-cdp-verify.js'
# Renderer entries over CDP: store grouping, session check, and deletion guard for the
# removed AI image studio: 10 assertions, ports 9390/9391 (SHOPILOT_ENTRIES_CDP_PORT / _SITE_PORT).
Run-Step 'renderer-entries' 'node tools/acceptance/renderer-entries-cdp-verify.js'
# Asset library (AI tool): import via file input, search/tag/edit, use as chat-image reference,
# delete, AI-source filter, persistence. Ports 9416 (SHOPILOT_ASSETS_CDP_PORT).
Run-Step 'asset-library' 'node tools/acceptance/asset-library-cdp-verify.js'
# 浏览器扩展：安装/启停/重载/删除、Chrome 工具栏扩展菜单与管理页、本地加载（验收构建）。
Run-Step 'extensions' 'node tools/acceptance/extensions-cdp-verify.js'
Run-Step 'm4-full' 'node tools/acceptance/m4-runner.js'
# AI suites (2026-11-29 audit): these were package.json-only aliases; without them the
# full pipeline never exercised the AI config / assistant / tool-settings UI.
Run-Step 'ai-config' 'node tools/acceptance/ai-config-cdp-verify.js'
Run-Step 'ai-tool-settings' 'node tools/acceptance/ai-tool-settings-cdp-verify.js'
Run-Step 'assistant' 'node tools/acceptance/assistant-cdp-verify.js'
# Agent suites were previously manual-only (audit P2-G): they cover the Job state machine,
# tool/skill/plugin gates, memory governance and the packaged app, so they belong here.
Run-Step 'agent-cdp' 'node tools/acceptance/agent-cdp-runner.js'
Run-Step 'agent-domain-cdp' 'node tools/acceptance/agent-domain-cdp-verify.js'
Run-Step 'agent-memory-resilience' 'node tools/acceptance/agent-memory-resilience-verify.js'
Run-Step 'packaged-agent-smoke' 'node tools/acceptance/packaged-agent-smoke.js'
Run-Step 'manifest' 'node tools/release/release-manifest.js'
Kill-ShopPilot

# Housekeeping: every CDP suite creates its own %TEMP%\shopilot-* userData dir and nothing
# reclaims it (measured 2026-10-18: 852 dirs / ~9.8 GB accumulated since 2026-09-11).
# Prune only entries older than a day so the runs from today stay available for inspection.
$tempStale = Get-ChildItem -Path $env:TEMP -Directory -Filter 'shopilot-*' -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) }
if ($tempStale) {
  $pruned = 0
  $freed = 0
  foreach ($dir in $tempStale) {
    try {
      $size = (Get-ChildItem -Path $dir.FullName -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
      Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction Stop
      $pruned++
      if ($size) { $freed += $size }
    } catch { }
  }
  Write-Host ("TEMP_PRUNED dirs={0} freed={1:N1}MB" -f $pruned, ($freed / 1MB))
}

Write-Host ""
Write-Host "===== SUMMARY ====="
$failed = @()
foreach ($k in $results.Keys) {
  Write-Host ("{0,-16} exit={1}" -f $k, $results[$k])
  if ($results[$k] -ne 0) { $failed += $k }
}
if ($failed.Count -gt 0) { Write-Host ("ACCEPTANCE_FAILED: " + ($failed -join ',')); exit 1 }
Write-Host 'ACCEPTANCE_ALL_PASSED'
exit 0
