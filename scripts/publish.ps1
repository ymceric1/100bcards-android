# 把当前目录推成一个 GitHub 仓库（需要先装 git 并配好凭据）
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts\publish.ps1 -Repo git@github.com:you/100bcards-android.git
param(
    [Parameter(Mandatory = $true)][string]$Repo,
    [string]$Branch = 'main'
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
Set-Location $root

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host '没找到 git。Windows 上可以：' -ForegroundColor Yellow
    Write-Host '  winget install --id Git.Git -e   或   https://git-scm.com/download/win'
    Write-Host '装好后重开终端再跑本脚本。'
    exit 1
}

if (-not (Test-Path (Join-Path $root '.git'))) {
    git init
    git checkout -b $Branch 2>$null
}

git add -A
git -c user.name='100bcards' -c user.email='noreply@localhost' commit -m 'feat: 100bcards 离线安卓封装（含跳过市场等待设置项）'
if ($LASTEXITCODE -ne 0) { Write-Host '没有新改动可提交，继续推送。' }

$existing = git remote 2>$null
if ($existing -notcontains 'origin') { git remote add origin $Repo } else { git remote set-url origin $Repo }

git push -u origin $Branch
Write-Host ''
Write-Host '推送完成。打开 GitHub 仓库 → Actions → build-apk，等它跑完在 Artifacts 里下载 APK。' -ForegroundColor Green
