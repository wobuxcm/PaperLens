#requires -Version 7.0
param([string]$Destination)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $Destination) { $Destination = Join-Path $root 'PaperLens.exe' }
& (Join-Path $PSScriptRoot 'build-ocr.ps1')
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
# Package the application's own PNG artwork as a multi-size Windows icon.
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Image]::FromFile((Join-Path $root 'frontend\public\assets\app-icon.png'))
$iconPath = Join-Path $PSScriptRoot 'bin\PaperLens.ico'
$writer = [IO.BinaryWriter]::new([IO.File]::Create($iconPath))
try {
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Count)
    $offset = 6 + 16 * $sizes.Count
    $buffers = @()
    foreach ($dimension in $sizes) {
        $bmp = [System.Drawing.Bitmap]::new($image,$dimension,$dimension)
        $stream = [IO.MemoryStream]::new()
        try {
            $bmp.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
            $bytes = $stream.ToArray()
            $buffers += ,$bytes
            $writer.Write([byte]($dimension % 256))
            $writer.Write([byte]($dimension % 256))
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$bytes.Length)
            $writer.Write([uint32]$offset)
            $offset += $bytes.Length
        } finally {
            $bmp.Dispose()
            $stream.Dispose()
        }
    }
    foreach ($buffer in $buffers) { $writer.Write([byte[]]$buffer) }
} finally {
    $writer.Dispose()
    $image.Dispose()
}
$refs = @('System.Windows.Forms.dll','System.Drawing.dll','System.Web.Extensions.dll')
$argsList = @('/target:winexe','/nologo','/platform:x64','/optimize+','/codepage:65001',"/out:$Destination","/win32icon:$iconPath")
$argsList += $refs | ForEach-Object { "/reference:$_" }
& $compiler @argsList (Join-Path $PSScriptRoot 'PaperLens.cs')
if ($LASTEXITCODE -ne 0) { throw "PaperLens desktop build failed." }
Get-Item -LiteralPath $Destination | Select-Object FullName, Length
