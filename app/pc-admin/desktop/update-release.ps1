# PowerShell 7 on the Windows test release workstation. No private key export.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Initialize','PublicKey','Sign')][string]$Action,
  [Parameter(Mandatory)][string]$OutputFile,
  [string]$Installer,
  [string]$ServerOrigin
)
$ErrorActionPreference='Stop'
$keyName='Yixiaoxiu.Workbench.InternalUpdates.v1'
$provider=[System.Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
if($Action -eq 'Initialize' -and ![System.Security.Cryptography.CngKey]::Exists($keyName,$provider)){
  $options=[System.Security.Cryptography.CngKeyCreationParameters]::new()
  $options.Provider=$provider
  $options.ExportPolicy=[System.Security.Cryptography.CngExportPolicies]::None
  $options.KeyUsage=[System.Security.Cryptography.CngKeyUsages]::Signing
  [System.Security.Cryptography.CngKey]::Create([System.Security.Cryptography.CngAlgorithm]::ECDsaP256,$keyName,$options).Dispose()
}
$key=[System.Security.Cryptography.CngKey]::Open($keyName,$provider)
try {
  if($key.IsMachineKey -or $key.ExportPolicy -ne 0 -or $key.KeySize -ne 256){throw 'UNEXPECTED_SIGNING_KEY'}
  $signer=[System.Security.Cryptography.ECDsaCng]::new($key)
  try {
    $value=[Convert]::ToBase64String($signer.ExportSubjectPublicKeyInfo())
    if($Action -eq 'Sign'){
      $file=Get-Item -LiteralPath $Installer
      if($file.Name -cnotmatch '^Yixiaoxiu-Workbench-(\d+\.\d+\.\d+)-x64-Setup\.exe$'){throw 'INVALID_INSTALLER'}
      $version=$Matches[1]
      $build=Get-Content -Raw -LiteralPath (Join-Path $file.DirectoryName 'desktop-build.json') | ConvertFrom-Json
      $hash=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
      if($build.installer.sha256 -cne $hash -or $build.installer.bytes -ne $file.Length -or $build.installer.file -cne $file.Name -or
        $build.serverOrigin -cne $ServerOrigin -or $build.testUpdatePublicKey -cne $value -or $ServerOrigin -cnotmatch '^https://[a-z0-9.-]+$'){throw 'BUILD_MISMATCH'}
      $payload=[ordered]@{channel='yixiaoxiu-windows-x64-test-v1';origin=$ServerOrigin;version=$version;bytes=$file.Length;sha256=$hash}|ConvertTo-Json -Compress
      $bytes=[Text.Encoding]::UTF8.GetBytes($payload)
      $signature=$signer.SignData($bytes,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.DSASignatureFormat]::IeeeP1363FixedFieldConcatenation)
      $value=[ordered]@{payload=[Convert]::ToBase64String($bytes);signature=[Convert]::ToBase64String($signature)}|ConvertTo-Json -Compress
    }
    Set-Content -LiteralPath $OutputFile -Value $value -Encoding utf8NoBOM
  } finally {$signer.Dispose()}
} finally {$key.Dispose()}
