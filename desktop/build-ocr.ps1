#requires -Version 7.0
$ErrorActionPreference = 'Stop'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$metadata = Join-Path $env:WINDIR 'System32\WinMetadata'
$facades = Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL'
$dest = Join-Path $PSScriptRoot 'bin'
New-Item -Force -ItemType Directory -Path $dest | Out-Null
$refs = @("$framework\System.Runtime.WindowsRuntime.dll")
foreach ($name in 'System.Runtime','System.Runtime.InteropServices.WindowsRuntime','System.Threading.Tasks','System.Collections') {
    $refs += (Get-ChildItem -Path (Join-Path $facades $name) -Recurse -Filter "$name.dll" | Select-Object -First 1).FullName
}
foreach ($name in 'Foundation','Media','Globalization','Storage','Graphics') {
    $refs += "$metadata\Windows.$name.winmd"
}
$compilerArgs = @('/nologo','/target:exe','/optimize+',"/out:$dest\WindowsOcr.exe") + ($refs | ForEach-Object { "/reference:$_" })
& "$framework\csc.exe" @compilerArgs "$PSScriptRoot\WindowsOcr.cs"
if ($LASTEXITCODE -ne 0) { throw 'Windows OCR helper build failed.' }
