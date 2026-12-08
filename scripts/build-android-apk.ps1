$ErrorActionPreference = "Stop"

$jdk = if ($env:JAVA_HOME -and (Test-Path $env:JAVA_HOME)) {
  $env:JAVA_HOME
} else {
  Get-ChildItem "C:\Program Files\Eclipse Adoptium" -Directory -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending |
    Select-Object -First 1 -ExpandProperty FullName
}
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
$ndk = if ($env:NDK_HOME) {
  $env:NDK_HOME
} else {
  Get-ChildItem "$sdk\ndk" -Directory -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending |
    Select-Object -First 1 -ExpandProperty FullName
}

if (-not $jdk -or -not (Test-Path $sdk) -or -not $ndk) {
  throw "Missing JAVA_HOME, ANDROID_HOME, or NDK_HOME. Ensure JDK 17 + Android SDK + NDK are installed."
}

$env:JAVA_HOME = $jdk
$env:ANDROID_HOME = $sdk
$env:NDK_HOME = $ndk
$env:JAVA_TOOL_OPTIONS = "-Djava.net.preferIPv4Stack=true"
$env:GRADLE_OPTS = "-Djava.net.preferIPv4Stack=true"
$env:PATH = "$jdk\bin;$sdk\platform-tools;$env:PATH"

$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  Write-Host "[1/4] Building frontend (dist/)..."
  npm run build

  Write-Host "[2/4] Cross-compiling Rust library for aarch64-linux-android..."
  # Uses tauri android build up to Cargo compilation cleanly; if symlink fails without Developer Mode, we copy the .so manually below.
  $env:CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER = "$ndk\toolchains\llvm\prebuilt\windows-x86_64\bin\aarch64-linux-android24-clang.cmd"
  $env:CC_aarch64_linux_android = "$ndk\toolchains\llvm\prebuilt\windows-x86_64\bin\aarch64-linux-android24-clang.cmd"
  $env:CXX_aarch64_linux_android = "$ndk\toolchains\llvm\prebuilt\windows-x86_64\bin\aarch64-linux-android24-clang++.cmd"
  $env:AR_aarch64_linux_android = "$ndk\toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-ar.exe"
  $env:RANLIB_aarch64_linux_android = "$ndk\toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-ranlib.exe"

  Push-Location "src-tauri"
  try {
    cargo build --release --package kith --target aarch64-linux-android --features "tauri/custom-protocol" --lib
  } finally {
    Pop-Location
  }

  Write-Host "[3/4] Stripping symbols & staging native .so and dist/ assets..."
  $strip = "$ndk\toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-strip.exe"
  $jniDir = "src-tauri\gen\android\app\src\main\jniLibs\arm64-v8a"
  New-Item -ItemType Directory -Force -Path $jniDir | Out-Null
  Copy-Item "src-tauri\target\aarch64-linux-android\release\libkith_lib.so" "$jniDir\libkith_lib.so" -Force
  if (Test-Path $strip) {
    & $strip --strip-unneeded "$jniDir\libkith_lib.so"
  }

  $assetsDir = "src-tauri\gen\android\app\src\main\assets"
  New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null
  Copy-Item "dist\*" "$assetsDir\" -Recurse -Force

  Write-Host "[4/4] Assembling signed debug APK with Gradle..."
  Remove-Item "src-tauri\gen\android\app\build\outputs\apk\arm64\debug\*.apk" -Force -ErrorAction SilentlyContinue
  Push-Location "src-tauri\gen\android"
  try {
    cmd /c "gradlew.bat assembleArm64Debug -x rustBuildArm64Debug -PabiList=arm64-v8a -PtargetList=aarch64 -ParchList=arm64"
  } finally {
    Pop-Location
  }

  $apk = "src-tauri\gen\android\app\build\outputs\apk\arm64\debug\app-arm64-debug.apk"
  if (Test-Path $apk) {
    $mb = [math]::Round((Get-Item $apk).Length / 1MB, 2)
    Write-Host "APK ready: $apk ($mb MB)"
  }
} finally {
  Pop-Location
}
