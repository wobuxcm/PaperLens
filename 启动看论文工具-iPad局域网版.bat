@echo off
setlocal
if exist "%~dp0PaperLens.exe" (
    if "%~1"=="" (
        start "" "%~dp0PaperLens.exe" --lan
    ) else (
        start "" "%~dp0PaperLens.exe" --lan --pdf "%~f1"
    )
) else (
    if "%~1"=="" (
        pwsh.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_paper_lens.ps1" -Lan
    ) else (
        pwsh.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start_paper_lens.ps1" -Lan -PdfPath "%~f1"
    )
    if errorlevel 1 pause
)
endlocal
