param(
  [Parameter(Mandatory = $true)][string]$StageDir,
  [Parameter(Mandatory = $true)][string]$OutWxs
)

$ErrorActionPreference = 'Stop'
$rootFull = [System.IO.Path]::GetFullPath($StageDir).TrimEnd('\', '/')
if (-not (Test-Path -LiteralPath $rootFull)) {
  throw "StageDir not found: $rootFull"
}

$sha = [System.Security.Cryptography.SHA256]::Create()
function New-DeterministicGuid([string]$Seed) {
  $bytes = [System.Text.Encoding]::UTF8.GetBytes("ClaudeZH-MSI::$Seed")
  $hash = $sha.ComputeHash($bytes)
  $guidBytes = New-Object byte[] 16
  [Array]::Copy($hash, 0, $guidBytes, 0, 16)
  $guidBytes[6] = ($guidBytes[6] -band 0x0F) -bor 0x50
  $guidBytes[8] = ($guidBytes[8] -band 0x3F) -bor 0x80
  return ([Guid]::new($guidBytes)).ToString().ToUpperInvariant()
}

function Escape-Xml([string]$Text) {
  return [System.Security.SecurityElement]::Escape($Text)
}

$dirIds = @{}
$dirIds[''] = 'INSTALLFOLDER'
$allSubDirs = [System.Collections.Generic.List[string]]::new()
$dirCounter = 0

foreach ($dir in (Get-ChildItem -LiteralPath $rootFull -Directory -Recurse | Sort-Object FullName)) {
  $rel = $dir.FullName.Substring($rootFull.Length).TrimStart('\', '/')
  $dirCounter++
  $dirId = "d_$dirCounter"
  $dirIds[$rel] = $dirId
  $allSubDirs.Add($rel)
}

# Build parent -> child directories map for nested Directory elements
$childDirs = @{}
foreach ($rel in $allSubDirs) {
  $parent = [System.IO.Path]::GetDirectoryName($rel)
  if ($null -eq $parent) { $parent = '' }
  if (-not $childDirs.ContainsKey($parent)) { $childDirs[$parent] = [System.Collections.Generic.List[string]]::new() }
  $childDirs[$parent].Add($rel)
}

$sb = [System.Text.StringBuilder]::new(2 * 1024 * 1024)
[void]$sb.AppendLine('<Wix xmlns="http://wixtoolset.org/schemas/v4/wxs">')
[void]$sb.AppendLine('  <Fragment>')
[void]$sb.AppendLine('    <DirectoryRef Id="INSTALLFOLDER">')

function Write-DirTree([string]$RelPath, [int]$Indent) {
  if (-not $childDirs.ContainsKey($RelPath)) { return }
  $pad = ' ' * $Indent
  foreach ($child in $childDirs[$RelPath]) {
    $id = $dirIds[$child]
    $name = Escape-Xml ([System.IO.Path]::GetFileName($child))
    if ($childDirs.ContainsKey($child)) {
      [void]$sb.AppendLine("$pad<Directory Id=""$id"" Name=""$name"">")
      Write-DirTree $child ($Indent + 2)
      [void]$sb.AppendLine("$pad</Directory>")
    } else {
      [void]$sb.AppendLine("$pad<Directory Id=""$id"" Name=""$name"" />")
    }
  }
}

Write-DirTree '' 6
[void]$sb.AppendLine('    </DirectoryRef>')
[void]$sb.AppendLine('  </Fragment>')
[void]$sb.AppendLine('  <Fragment>')
[void]$sb.AppendLine('    <ComponentGroup Id="HarvestedFiles">')

# Register HKCU-keyed per-file components to satisfy ICE38 cleanly for per-user LocalAppData installs.
$fileCounter = 0
foreach ($file in (Get-ChildItem -LiteralPath $rootFull -File -Recurse | Sort-Object FullName)) {
  $rel = $file.FullName.Substring($rootFull.Length).TrimStart('\', '/')
  $relDir = [System.IO.Path]::GetDirectoryName($rel)
  if ($null -eq $relDir) { $relDir = '' }
  $dirId = $dirIds[$relDir]
  $fileCounter++
  $cid = "c_$fileCounter"
  $fid = "f_$fileCounter"
  $guid = New-DeterministicGuid "file::$rel"
  $src = Escape-Xml $file.FullName
  [void]$sb.AppendLine("      <Component Id=""$cid"" Directory=""$dirId"" Guid=""$guid"">")
  [void]$sb.AppendLine("        <RegistryValue Root=""HKCU"" Key=""Software\ClaudeZH\Files"" Name=""$cid"" Type=""integer"" Value=""1"" KeyPath=""yes"" />")
  [void]$sb.AppendLine("        <File Id=""$fid"" Source=""$src"" />")
  [void]$sb.AppendLine('      </Component>')
}

# Register RemoveFolder (removes empty directories only on uninstall) to satisfy ICE64 cleanly without touching user data.
$rmGuid = New-DeterministicGuid 'dir::cleanup'
[void]$sb.AppendLine("      <Component Id=""c_dir_cleanup"" Directory=""INSTALLFOLDER"" Guid=""$rmGuid"">")
[void]$sb.AppendLine('        <RegistryValue Root="HKCU" Key="Software\ClaudeZH" Name="DirCleanup" Type="integer" Value="1" KeyPath="yes" />')
$rmCounter = 0
foreach ($rel in ($allSubDirs | Sort-Object -Descending { $_.Length })) {
  $rmCounter++
  $dirId = $dirIds[$rel]
  [void]$sb.AppendLine("        <RemoveFolder Id=""rm_$rmCounter"" Directory=""$dirId"" On=""uninstall"" />")
}
[void]$sb.AppendLine('      </Component>')

[void]$sb.AppendLine('    </ComponentGroup>')
[void]$sb.AppendLine('  </Fragment>')
[void]$sb.AppendLine('</Wix>')

$outDir = Split-Path -Parent ([System.IO.Path]::GetFullPath($OutWxs))
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
[System.IO.File]::WriteAllText($OutWxs, $sb.ToString(), [System.Text.UTF8Encoding]::new($false))
$sha.Dispose()
Write-Output "GENERATED_WXS dirs=$dirCounter files=$fileCounter out=$OutWxs"
