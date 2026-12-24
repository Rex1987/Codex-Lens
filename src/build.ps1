#requires -Version 7.0
# Rebuild the WinForms host from the sources and libraries supplied in this ZIP.
$ErrorActionPreference='Stop'
$base=Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $base
try {
    & '.\runtime\node.exe' --no-warnings --test .\src\tests.cjs
    if ($LASTEXITCODE -ne 0) {throw 'Test failure'}
    & '.\runtime\node.exe' -e "new (require('node:vm').Script)(require('node:fs').readFileSync('src/lens.html','utf8').split('<script>')[1].split('</script>')[0]);"
    if ($LASTEXITCODE -ne 0) {throw 'Invalid UI script'}
    $compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /out:CodexLens.exe /reference:Microsoft.Web.WebView2.Core.dll /reference:Microsoft.Web.WebView2.WinForms.dll src\Lens.cs
    if ($LASTEXITCODE -ne 0) {throw 'Compilation failed'}
    Get-Item -LiteralPath .\CodexLens.exe | Select-Object Name,Length
} finally {
    Pop-Location
}
