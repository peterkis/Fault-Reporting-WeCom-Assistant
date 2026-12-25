param(
  [ValidateSet('Env','Setup','Check','Build','Dev','Package','Test','Integration')][string]$Action='Env',
  [string]$ServerOrigin,
  [string]$TestUpdatePublicKeyFile,
  [string]$Profile='development',
  [string]$CurrentShardReport
)
$ErrorActionPreference='Stop'
$desktopRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$desktopLocal=[IO.Path]::GetFullPath((Join-Path $desktopRoot '.local/electron'))
if(-not $desktopRoot.StartsWith('D:\',[StringComparison]::OrdinalIgnoreCase)){throw 'DESKTOP_DEVELOPMENT_REQUIRES_D_DRIVE'}
function Assert-DesktopPath([string]$Target){
  $resolved=[IO.Path]::GetFullPath($Target)
  if($resolved -ne $desktopLocal -and -not $resolved.StartsWith($desktopLocal+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'DESKTOP_PATH_OUTSIDE_OWNED_ROOT'}
  $part=$resolved
  while($part){
    if(Test-Path -LiteralPath $part){if((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'DESKTOP_REPARSE_POINT_REJECTED'}}
    $part=[IO.Path]::GetDirectoryName($part)
  }
  return $resolved
}
foreach($relative in @('tools','cache/npm','cache/electron','cache/electron-builder','cache/node-compile','cache/node-gyp','temp','compiled','stage','releases','profiles','logs')){
  $directory=Assert-DesktopPath (Join-Path $desktopLocal $relative)
  New-Item -ItemType Directory -Path $directory -Force | Out-Null
}
$probe=Join-Path $desktopLocal ('temp/write-'+[Guid]::NewGuid().ToString('N'))
[IO.File]::WriteAllText($probe,'probe');Remove-Item -LiteralPath $probe
$env:TEMP=Join-Path $desktopLocal 'temp';$env:TMP=$env:TEMP;$env:TMPDIR=$env:TEMP
$env:npm_config_cache=Join-Path $desktopLocal 'cache/npm'
$env:electron_config_cache=Join-Path $desktopLocal 'cache/electron'
$env:ELECTRON_CACHE=$env:electron_config_cache
$env:ELECTRON_BUILDER_CACHE=Join-Path $desktopLocal 'cache/electron-builder'
$env:NODE_COMPILE_CACHE=Join-Path $desktopLocal 'cache/node-compile'
$env:npm_config_devdir=Join-Path $desktopLocal 'cache/node-gyp'
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
$versions=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'versions.json') -Raw | ConvertFrom-Json
$nodeName='node-v'+$versions.node+'-win-x64'
$nodeDirectory=Join-Path $desktopLocal ('tools/'+$nodeName)
$nodeExe=Join-Path $nodeDirectory 'node.exe'
if($Action -eq 'Setup' -and -not (Test-Path -LiteralPath $nodeExe)){
  $archive=Assert-DesktopPath (Join-Path $desktopLocal ('tools/'+$nodeName+'.zip'))
  $base='https://nodejs.org/dist/v'+$versions.node+'/'
  $checks=(Invoke-WebRequest -Uri ($base+'SHASUMS256.txt')).Content
  $line=@($checks -split "`n" | Where-Object { $_.TrimEnd().EndsWith('  '+$nodeName+'.zip') })
  if($line.Count -ne 1){throw 'NODE_OFFICIAL_CHECKSUM_MISSING'}
  if(-not (Test-Path -LiteralPath $archive)){Invoke-WebRequest -Uri ($base+$nodeName+'.zip') -OutFile $archive}
  if((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $line[0].Substring(0,64)){throw 'NODE_ARCHIVE_CHECKSUM_MISMATCH'}
  Expand-Archive -LiteralPath $archive -DestinationPath (Assert-DesktopPath (Join-Path $desktopLocal 'tools'))
}
if(-not (Test-Path -LiteralPath $nodeExe)){throw 'RUN_DESKTOP_SETUP_FIRST'}
$env:PATH=$nodeDirectory+';'+$env:PATH
if((& $nodeExe --version) -ne ('v'+$versions.node)){throw 'DESKTOP_NODE_VERSION_MISMATCH'}
if($Profile -notmatch '^[a-zA-Z0-9-]{1,64}$'){throw 'DESKTOP_PROFILE_INVALID'}
$env:WECOM_DESKTOP_DATA_ROOT=Assert-DesktopPath (Join-Path $desktopLocal ('profiles/'+$Profile))
New-Item -ItemType Directory -Path $env:WECOM_DESKTOP_DATA_ROOT -Force | Out-Null
function Invoke-DesktopNode([string[]]$Arguments){
  & $nodeExe @Arguments
  if($LASTEXITCODE -ne 0){throw ('DESKTOP_COMMAND_FAILED:'+ $Arguments[0])}
}
Push-Location $desktopRoot
try{
  if($Action -eq 'Setup'){
    Invoke-DesktopNode @((Join-Path $nodeDirectory 'node_modules/npm/bin/npm-cli.js'),'install','--save-dev','--save-exact',('electron@'+$versions.electron),('electron-builder@'+$versions.electronBuilder),'--ignore-scripts','--no-audit','--no-fund')
    # Version 45 uses install-electron; resolve its declared bin instead of guessing a global npx.
    $electronPackage=Get-Content 'node_modules/electron/package.json' -Raw | ConvertFrom-Json
    $installer=$electronPackage.bin.'install-electron'
    if($installer){Invoke-DesktopNode @((Join-Path $desktopRoot ('node_modules/electron/'+$installer)))}
    else{Invoke-DesktopNode @((Join-Path $desktopRoot 'node_modules/electron/install.js'))}
  }
  if($Action -eq 'Env' -or $Action -eq 'Setup'){
    [ordered]@{node=$nodeExe;localRoot=$desktopLocal;temp=$env:TEMP;npmCache=$env:npm_config_cache;electronCache=$env:electron_config_cache;builderCache=$env:ELECTRON_BUILDER_CACHE;profile=$env:WECOM_DESKTOP_DATA_ROOT}|ConvertTo-Json
    return
  }
  $tsc=Join-Path $desktopRoot 'node_modules/typescript/bin/tsc'
  Invoke-DesktopNode @($tsc,'-p',(Join-Path $PSScriptRoot 'tsconfig.json'))
  if($Action -eq 'Check'){return}
  if($Action -eq 'Test'){
    Invoke-DesktopNode @('--test',(Join-Path $desktopLocal 'compiled/policy.test.mjs'),(Join-Path $desktopLocal 'compiled/startup-state.test.mjs'),(Join-Path $desktopLocal 'compiled/navigation-errors.test.mjs'))
    return
  }
  if($Action -eq 'Integration'){
    $env:WECOM_DESKTOP_INTEGRATION='true'
    if($CurrentShardReport){
      # Full CI needs the routed per-file receipts for Electron and both graphics tests.
      Invoke-DesktopNode @((Join-Path $desktopRoot '.build/tools/run-tests.mjs'),'--current-full','--shard','windows','--report-dir',$CurrentShardReport)
    }else{
      Invoke-DesktopNode @('--test','--test-reporter=tap','--test-concurrency=1',(Join-Path $desktopRoot '.build/runtime/tests/pc-admin-electron.browser.test.mjs'))
    }
    return
  }
  if(-not $ServerOrigin){throw 'DESKTOP_SERVER_ORIGIN_REQUIRED'}
  $parsed=[Uri]$ServerOrigin
  if($parsed.Scheme -ne 'https' -or $parsed.GetLeftPart([UriPartial]::Authority) -cne $ServerOrigin -or $parsed.UserInfo -or $parsed.Host.EndsWith('.invalid')){throw 'DESKTOP_HTTPS_ORIGIN_REQUIRED'}
  $stage=Assert-DesktopPath (Join-Path $desktopLocal 'stage')
  # The .NET Framework compiler and WPF ship with the Windows x64 build host.
  # Store the helper inside ASAR as data. Its running copy must not lock the install tree.
  $framework=Join-Path $env:windir 'Microsoft.NET/Framework64/v4.0.30319'
  $helper=Assert-DesktopPath (Join-Path $stage 'updater.bin')
  & "$framework\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /warnaserror+ "/out:$helper" "/win32icon:$PSScriptRoot\icon.ico" "/resource:$PSScriptRoot\icon.png,icon.png" "/resource:$PSScriptRoot\Updater.xaml,Updater.xaml" "/reference:$framework\WPF\PresentationCore.dll" "/reference:$framework\WPF\PresentationFramework.dll" "/reference:$framework\WPF\WindowsBase.dll" "/reference:$framework\System.Xaml.dll" "$PSScriptRoot\Updater.cs"
  if($LASTEXITCODE -ne 0){throw 'UPDATER_BUILD_FAILED'}
  # The staging allowlist prevents root dependencies, private settings and server code entering the package.
  foreach($file in @('main.mjs','updates.mjs','update-window.mjs','policy.mjs','startup-state.mjs','valley-window.mjs','valley-preload.cjs','preload.cjs','chrome.mjs','chrome-preload.cjs','startup.mjs','startup-preload.cjs','frame-playback.mjs')){Copy-Item -LiteralPath (Join-Path $desktopLocal ('compiled/'+$file)) -Destination (Join-Path $stage $file) -Force}
  $startupVideo=Join-Path $PSScriptRoot 'startup-video.mp4'
  if((Get-Item -LiteralPath $startupVideo).Length -ne 350437 -or (Get-FileHash -LiteralPath $startupVideo -Algorithm SHA256).Hash.ToLowerInvariant() -ne '0b52ad1a40dc473a6e6adce5b4ea2297f1ecf62ce73ec87e69d7e15eb5fea65b'){throw 'DESKTOP_STARTUP_VIDEO_SOURCE_MISMATCH'}
  $startupFrames=Join-Path $PSScriptRoot 'startup-frames'
  if((Get-Item -LiteralPath $startupFrames).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'DESKTOP_STARTUP_FRAMES_REPARSE_REJECTED'}
  $startupFrameManifest=Get-Content -LiteralPath (Join-Path $startupFrames 'manifest.json') -Raw | ConvertFrom-Json
  if($startupFrameManifest.schemaVersion -ne 1 -or $startupFrameManifest.width -ne 540 -or $startupFrameManifest.height -ne 540 -or $startupFrameManifest.frameCount -ne 68 -or $startupFrameManifest.fps -ne 30 -or $startupFrameManifest.format -cne 'webp' -or $startupFrameManifest.lossless -ne $true -or $startupFrameManifest.frames.Count -ne 68 -or $startupFrameManifest.source.file -cne 'startup-video.mp4' -or $startupFrameManifest.source.bytes -ne 350437 -or $startupFrameManifest.source.sha256 -cne '0b52ad1a40dc473a6e6adce5b4ea2297f1ecf62ce73ec87e69d7e15eb5fea65b'){throw 'DESKTOP_STARTUP_FRAMES_MANIFEST_INVALID'}
  $startupFrameFiles=@('startup-frames/manifest.json')
  foreach($index in 0..67){
    $file='startup-frames/'+$index.ToString('D3')+'.webp'
    $record=$startupFrameManifest.frames[$index]
    $source=Join-Path $PSScriptRoot $file
    $info=Get-Item -LiteralPath $source
    if($record.file -cne $file -or -not ($record.sha256 -cmatch '^[a-f0-9]{64}$') -or $info.PSIsContainer -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $info.Length -ne $record.bytes -or (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -cne $record.sha256){throw 'DESKTOP_STARTUP_FRAME_SOURCE_MISMATCH'}
    $startupFrameFiles+=$file
  }
  $actualFrameEntries=@(Get-ChildItem -LiteralPath $startupFrames -Force)
  $expectedFrameNames=@($startupFrameFiles | ForEach-Object {[IO.Path]::GetFileName($_)})
  if($actualFrameEntries.Count -ne 69 -or @($actualFrameEntries | Where-Object {$_.PSIsContainer -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $_.Name -cnotin $expectedFrameNames}).Count -ne 0){throw 'DESKTOP_STARTUP_FRAMES_INVENTORY_INVALID'}
  $stagedFrames=Assert-DesktopPath (Join-Path $stage 'startup-frames')
  New-Item -ItemType Directory -Path $stagedFrames -Force | Out-Null
  foreach($file in $startupFrameFiles){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $stage $file) -Force}
  foreach($file in @('unavailable.html','chrome.html','login-chrome.html','chrome.css','recovery-valley.jpg','valley.html','valley.css','startup.html','startup.css','startup-video.mp4','icon.ico','tray.ico','icon.png')){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $stage -Force}
  $desktopConfig=@{schemaVersion=1;serverOrigin=$ServerOrigin}
  if($TestUpdatePublicKeyFile){
    $desktopConfig.testUpdatePublicKey=(Get-Content -LiteralPath $TestUpdatePublicKeyFile -Raw).Trim()
    if($desktopConfig.testUpdatePublicKey -cnotmatch '^[A-Za-z0-9+/]{122}==$'){throw 'INVALID_TEST_UPDATE_KEY'}
  }
  $desktopConfig|ConvertTo-Json -Compress|Set-Content -LiteralPath (Join-Path $stage 'desktop.config.json') -Encoding utf8
  @{name='wecom-it-workbench';productName='医小修工作台';version=$versions.application;private=$true;type='module';main='main.mjs';description='信息科工单工作台';author='Hospital IT';license='UNLICENSED';dependencies=@{}}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $stage 'package.json') -Encoding utf8
  if($Action -eq 'Dev'){& (Join-Path $desktopRoot 'node_modules/electron/dist/electron.exe') $stage;return}
  if($Action -eq 'Package'){
    $config=@{appId='cn.mobimedical.yixiaoxiu.workbench';productName='医小修工作台';electronVersion=$versions.electron;electronDist=(Join-Path $desktopRoot 'node_modules/electron/dist');electronDownload=@{cache=$env:electron_config_cache};asar=$true;directories=@{app=$stage;output=(Join-Path $desktopLocal 'releases')};files=(@('!node_modules/**/*','main.mjs','updates.mjs','update-window.mjs','policy.mjs','startup-state.mjs','valley-window.mjs','valley-preload.cjs','preload.cjs','unavailable.html','chrome.html','login-chrome.html','chrome.css','recovery-valley.jpg','valley.html','valley.css','chrome.mjs','chrome-preload.cjs','startup.html','startup.css','startup.mjs','startup-preload.cjs','frame-playback.mjs','startup-video.mp4','desktop.config.json','icon.ico','tray.ico','icon.png','package.json')+$startupFrameFiles);win=@{target=@(@{target='nsis';arch=@('x64')});icon=(Join-Path $stage 'icon.ico')};nsis=@{
      # Preselect the current user on first install. NSIS keeps the existing scope on upgrade.
      oneClick=$false
      perMachine=$false
      selectPerMachineByDefault=$false
      allowToChangeInstallationDirectory=$true
      createDesktopShortcut=$true
      createStartMenuShortcut=$true
      include=(Join-Path $PSScriptRoot 'installer.nsh')
    };artifactName='Yixiaoxiu-Workbench-${version}-${arch}-Setup.${ext}'}
    $config.files+='updater.bin'
    $configFile=Join-Path $desktopLocal 'builder.json';$config|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $configFile -Encoding utf8
    Invoke-DesktopNode @((Join-Path $desktopRoot 'node_modules/electron-builder/cli.js'),'--config',$configFile,'--win','--x64','--publish','never')
    Invoke-DesktopNode @((Join-Path $desktopLocal 'compiled/verify-package.mjs'))
    Get-ChildItem -LiteralPath (Join-Path $desktopLocal 'releases') -Filter '*Setup.exe' | ForEach-Object {Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256}
  }
}finally{Pop-Location}
