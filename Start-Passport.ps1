[CmdletBinding()]
param(
    [string] $DeviceIP,
    [switch] $Discover,
    [string] $WindowTitle,
    [string] $PythonPath,
    [ValidateRange(1024, 65535)] [int] $DevToolsPort = 27183
)

$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$nodeVersion = [version]((& $node --version).TrimStart('v'))
if ($nodeVersion.Major -lt 22) { throw 'Node.js 22 or later is required.' }
$bridge = Join-Path $PSScriptRoot 'passport-bridge.cjs'

if ($Discover) {
    & $node $bridge --discover
    exit $LASTEXITCODE
}

$ip = $null
if (-not [System.Net.IPAddress]::TryParse($DeviceIP, [ref] $ip) -or
    $ip.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
    $ip.ToString() -ne $DeviceIP) {
    throw 'Pass the device IPv4 address with -DeviceIP or use -Discover first.'
}

$bridgeArgs = @('--device-ip', $DeviceIP, '--devtools-port', "$DevToolsPort")
if ($WindowTitle) { $bridgeArgs += @('--window-title', $WindowTitle) }
if ($PythonPath) { $bridgeArgs += @('--python', $PythonPath) }
& $node $bridge @bridgeArgs
exit $LASTEXITCODE
