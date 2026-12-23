#requires -Version 7.0
# Recreate only project-local CPython and packages, leaving global Python intact.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root '.runtime'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $runtime 'python'
$env:UV_PYTHON_BIN_DIR = Join-Path $runtime 'bin'
$env:UV_CACHE_DIR = Join-Path $root '.work\uv-cache'
$env:UV_PROJECT_ENVIRONMENT = Join-Path $runtime 'venv'
$env:UV_SYSTEM_CERTS = 'true'
$uv = Join-Path $runtime 'tools\bin\uv.exe'
if (-not (Test-Path -LiteralPath $uv)) {
    $existing = Get-Command uv.exe -ErrorAction SilentlyContinue
    if ($existing) {
        $uv = $existing.Source
    } elseif (Get-Command python.exe -ErrorAction SilentlyContinue) {
        & python.exe -m pip install --disable-pip-version-check --target (Join-Path $runtime 'tools') 'uv==0.14.0'
        if ($LASTEXITCODE -ne 0) { throw '项目内 uv 安装失败。请检查网络和 Python 的 pip 组件。' }
    } else {
        throw '从源代码准备环境需要 uv 或带 pip 的 Python。日常使用可直接完整解压便携包。'
    }
}
& $uv sync --project (Join-Path $root 'backend') --managed-python --python 3.13 --frozen
if ($LASTEXITCODE -ne 0) { throw '无法按 backend/uv.lock 还原运行环境。' }
Write-Host 'PaperLens 项目运行环境就绪。'
