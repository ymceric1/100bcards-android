# 免 Gradle 手工构建 APK：aapt2 + javac + d8 + zipalign + apksigner
#
# 用法（pwsh 7 或 Windows PowerShell 5.1 均可）：
#   powershell -ExecutionPolicy Bypass -File scripts\build-apk.ps1
#
# 需要先准备：
#   JAVA_HOME  指向 JDK 17
#   ANDROID_SDK_ROOT 指向 Android SDK（要含 build-tools;34.0.0 与 platforms;android-34）
# 也可以把工具链放成  ../android-build/jdk 和 ../android-build/sdk，脚本会自动发现。
#
# 注意：zipalign.exe 对长路径不友好（>100 字符会报 "Unable to open ... as zip archive"），
#      所以脚本把待对齐的 APK 复制到 C:\apkstage 这个短路径下再处理。

$ErrorActionPreference = 'Continue'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$proj = Split-Path -Parent $here
$ws = Split-Path -Parent $proj

# ---------- 定位工具链 ----------
$javaHome = $env:JAVA_HOME
$sdk = $env:ANDROID_SDK_ROOT
if (-not $sdk) { $sdk = $env:ANDROID_HOME }
$fallback = Join-Path $ws 'android-build'
if (-not (Test-Path (Join-Path $javaHome 'bin\javac.exe')) -and (Test-Path (Join-Path $fallback 'jdk\bin\javac.exe'))) {
    $javaHome = Join-Path $fallback 'jdk'
}
if (-not $sdk -or -not (Test-Path (Join-Path $sdk 'platforms\android-34\android.jar'))) {
    if (Test-Path (Join-Path $fallback 'sdk\platforms\android-34\android.jar')) { $sdk = Join-Path $fallback 'sdk' }
}

$bt = Join-Path $sdk 'build-tools\34.0.0'
$androidJar = Join-Path $sdk 'platforms\android-34\android.jar'
$javac = Join-Path $javaHome 'bin\javac.exe'
$keytool = Join-Path $javaHome 'bin\keytool.exe'
$aapt2 = Join-Path $bt 'aapt2.exe'
$d8 = Join-Path $bt 'd8.bat'
$zipalign = Join-Path $bt 'zipalign.exe'
$apksigner = Join-Path $bt 'apksigner.bat'

foreach ($p in @($javac, $keytool, $aapt2, $d8, $zipalign, $apksigner, $androidJar)) {
    if (-not (Test-Path $p)) {
        throw "缺少工具: $p`n请设置 JAVA_HOME / ANDROID_SDK_ROOT，或把工具链放到 $fallback"
    }
}
$env:JAVA_HOME = $javaHome
$env:PATH = "$javaHome\bin;$env:PATH"

$main = Join-Path $proj 'app\src\main'
$build = Join-Path $proj 'build'
Remove-Item $build -Recurse -Force -ErrorAction SilentlyContinue
foreach ($d in 'res', 'gen', 'classes', 'dex', 'apk') {
    New-Item -ItemType Directory -Force -Path (Join-Path $build $d) | Out-Null
}

Write-Host '[1/8] aapt2 compile 资源'
& $aapt2 compile --dir (Join-Path $main 'res') -o (Join-Path $build 'res\res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile 失败' }

Write-Host '[2/8] aapt2 link 生成基础 APK'
& $aapt2 link -o (Join-Path $build 'apk\base.apk') `
    -I $androidJar `
    --manifest (Join-Path $main 'AndroidManifest.xml') `
    -R (Join-Path $build 'res\res.zip') `
    --java (Join-Path $build 'gen') `
    --min-sdk-version 24 --target-sdk-version 34 `
    --version-code 1000000 --version-name 1.0.0 `
    --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link 失败' }

Write-Host '[3/8] javac 编译 Java'
$sources = @()
$sources += Get-ChildItem (Join-Path $main 'java') -Recurse -Filter *.java | ForEach-Object { $_.FullName }
$sources += Get-ChildItem (Join-Path $build 'gen') -Recurse -Filter *.java -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
& $javac --release 8 -encoding UTF-8 -nowarn -classpath $androidJar -d (Join-Path $build 'classes') @sources 2>&1 |
    Where-Object { $_ -notmatch '^注|^Note' } | ForEach-Object { Write-Host $_ }
if ($LASTEXITCODE -ne 0) { throw 'javac 编译失败' }

Write-Host '[4/8] d8 转 dex'
$classes = Get-ChildItem (Join-Path $build 'classes') -Recurse -Filter *.class | ForEach-Object { $_.FullName }
& cmd /c "`"$d8`" --release --min-api 24 --lib `"$androidJar`" --output `"$($build)\dex`" $($classes -join ' ')"
if ($LASTEXITCODE -ne 0) { throw 'd8 失败' }
if (-not (Test-Path (Join-Path $build 'dex\classes.dex'))) { throw 'classes.dex 未生成' }

Write-Host '[5/8] 组装 APK（写入 classes.dex 与 assets/index.html）'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$workApk = Join-Path $build 'apk\work.apk'
Copy-Item (Join-Path $build 'apk\base.apk') $workApk -Force
$zip = [System.IO.Compression.ZipFile]::Open($workApk, 'Update')
try {
    foreach ($pair in @(
            @{ name = 'classes.dex'; file = (Join-Path $build 'dex\classes.dex') },
            @{ name = 'assets/index.html'; file = (Join-Path $main 'assets\index.html') })) {
        $existing = $zip.Entries | Where-Object { $_.FullName -eq $pair.name }
        if ($existing) { $existing.Delete() }
        $entry = $zip.CreateEntry($pair.name, [System.IO.Compression.CompressionLevel]::Optimal)
        $stream = $entry.Open()
        $bytes = [System.IO.File]::ReadAllBytes($pair.file)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Dispose()
        Write-Host ("  + {0} ({1:N0} bytes)" -f $pair.name, $bytes.Length)
    }
} finally { $zip.Dispose() }

Write-Host '[6/8] zipalign（走短路径 C:\apkstage 规避长路径 bug）'
# zipalign.exe 是旧式 Windows 程序：自身路径和输入路径过长都会报
# "Unable to open ... as zip archive"，所以把 exe 和待处理文件都放到短路径下。
$stage = 'C:\apkstage'
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'bt') | Out-Null
Copy-Item $zipalign (Join-Path $stage 'bt\zipalign.exe') -Force
foreach ($dep in Get-ChildItem $bt -Filter '*.dll' -ErrorAction SilentlyContinue) {
    Copy-Item $dep.FullName (Join-Path $stage 'bt') -Force
}
$zipalign = Join-Path $stage 'bt\zipalign.exe'
Copy-Item $workApk (Join-Path $stage 'in.apk') -Force
& $zipalign -f -p 4 (Join-Path $stage 'in.apk') (Join-Path $stage 'out.apk')
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }

Write-Host '[7/8] 签名'
# 签名密钥固定在 keystore/100bcards.jks —— 不能放在 build/ 下面，
# 否则每次清理 build 都会重建密钥，安装包就无法覆盖升级了。
$ks = Join-Path $proj 'keystore\100bcards.jks'
if (-not (Test-Path $ks)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ks) | Out-Null
    Write-Host '  ! keystore 不存在，生成新密钥（此后所有版本请保留这个文件）' -ForegroundColor Yellow
    & $keytool -genkeypair -keystore $ks -storepass android -keypass android -alias androiddebugkey `
        -dname 'CN=Android Debug,O=Android,C=US' -keyalg RSA -keysize 2048 -validity 10000 2>&1 | Out-Null
}
$fp = (& $keytool -list -v -keystore $ks -storepass android 2>&1 |
    Select-String 'SHA256:' | Select-Object -First 1).Line
if ($fp) { Write-Host ('  签名指纹 ' + ($fp -replace '\s+', ' ').Trim()) }
$dist = Join-Path $ws 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$final = Join-Path $dist '100bcards-1.0.0.apk'
if (Test-Path $final) { Remove-Item $final -Force }
& $apksigner sign --ks $ks --ks-pass pass:android --key-pass pass:android --ks-key-alias androiddebugkey `
    --v1-signing-enabled true --v2-signing-enabled true --out $final (Join-Path $stage 'out.apk')
if ($LASTEXITCODE -ne 0) { throw 'apksigner 失败' }

Write-Host '[8/8] 验证'
& $apksigner verify --verbose --print-certs $final | Select-Object -First 10
& $aapt2 dump badging $final | Select-String -Pattern 'package:|launchable-activity|sdkVersion|targetSdkVersion|application-label' | Select-Object -First 6
Write-Host ''
Write-Host ("APK: {0}  ({1:N0} bytes)" -f $final, (Get-Item $final).Length)
