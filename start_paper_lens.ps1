#requires -Version 7.0
<#
.SYNOPSIS
    Launch the PaperLens tray app. Use -Lan only on a trusted network.
    -NoBrowser starts only the tray and service. -Quit closes this port's tray.
#>
param(
    [switch]$Lan,
    [ValidateRange(1,65535)][int]$Port = 8765,
    [string]$PdfPath = "",
    [switch]$NoBrowser,
    [switch]$Quit
)
$ErrorActionPreference = "Stop"
$exe = Join-Path $PSScriptRoot 'PaperLens.exe'
if (-not (Test-Path -LiteralPath $exe)) {
    & (Join-Path $PSScriptRoot 'desktop\build.ps1')
}
if (-not $Quit -and -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.runtime\venv\Lib\site-packages\fastapi'))) {
    & (Join-Path $PSScriptRoot 'desktop\prepare-runtime.ps1')
}
$options = @('--port', "$Port")
if ($Quit) {
    $options += '--quit'
} else {
    if ($Lan) { $options += '--lan' }
    if ($NoBrowser) { $options += '--no-browser' }
    if ($PdfPath) {
        $resolved = (Resolve-Path -LiteralPath $PdfPath -ErrorAction Stop).Path
        $options += @('--pdf', ('"' + $resolved + '"'))
    }
}
$proc = Start-Process -FilePath $exe -ArgumentList $options -WindowStyle Hidden -PassThru
$uri = "http://127.0.0.1:$Port/api/health"
function Get-PaperLensTarget {
    param([string]$Value, [string]$Default)
    if (-not $Value) { $Value = $Default }
    return [IO.Path]::GetFullPath($Value, (Join-Path $PSScriptRoot 'backend')).TrimEnd('\')
}
$expectedData = Get-PaperLensTarget $env:PAPERLENS_DATA_DIR (Join-Path $PSScriptRoot 'data')
$expectedDatabase = Get-PaperLensTarget $env:PAPERLENS_DB_PATH (Join-Path $expectedData 'paper_lens.db')
$expectedExchange = Get-PaperLensTarget $env:PAPERLENS_EXCHANGE_DIR (Join-Path $PSScriptRoot 'workspace_exchange')
for ($i=0; $i -lt 100; $i++) {
    try { $health = Invoke-RestMethod -Uri $uri -TimeoutSec 1 -NoProxy }
    catch { $health = $null }
    if ($health -and ($health.project_root -ne $PSScriptRoot -or $health.data_dir -ne $expectedData -or
        $health.db_path -ne $expectedDatabase -or $health.exchange_dir -ne $expectedExchange)) {
        throw "端口 $Port 正被其他服务或另一份 PaperLens 占用。请从对应托盘退出或另选 -Port。"
    }
    if ($Quit -and -not $health) { Write-Host 'PaperLens 已停止。'; return }
    if (-not $Quit -and $health.status -eq 'ok' -and (-not $Lan -or $health.lan_mode)) {
        Write-Host "PaperLens http://127.0.0.1:$Port/  ·  在系统托盘管理服务"
        return
    }
    if ($proc.HasExited -and $proc.ExitCode -ne 0) { throw "PaperLens 启动失败，退出码 $($proc.ExitCode)。" }
    Start-Sleep -Milliseconds 300
}
throw '等待 PaperLens 响应超时，请检查托盘状态和端口。'
