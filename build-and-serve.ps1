#!/usr/bin/env pwsh
# Build and serve progressive glTF in one command

Write-Host "`n🔨 Building progressive model...`n" -ForegroundColor Cyan
npm run build

if ($LASTEXITCODE -ne 0) {
    Write-Host "`n❌ Build failed" -ForegroundColor Red
    exit 1
}

Write-Host "`n✅ Build complete!`n" -ForegroundColor Green

Write-Host "🔍 Quick inspection:" -ForegroundColor Cyan
npm run inspect

Write-Host "`n🚀 Starting server...`n" -ForegroundColor Green
npm run serve
