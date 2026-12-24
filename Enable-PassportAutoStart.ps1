#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $DeviceIP,
    [ValidateRange(1024, 65535)] [int] $DevToolsPort = 27183,
    [string] $PythonPath
)

$ErrorActionPreference = 'Stop'
$ip = $null
if (-not [System.Net.IPAddress]::TryParse($DeviceIP, [ref] $ip) -or
    $ip.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or $ip.ToString() -ne $DeviceIP) {
    throw 'DeviceIP must be a valid IPv4 address.'
}

$node = (Get-Command node.exe).Source
if ([version]((& $node --version).TrimStart('v')) -lt [version]'22.0') {
    throw 'Node.js 22 or later is required.'
}
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$bridge = Join-Path $PSScriptRoot 'passport-bridge.cjs'
$launcher = Join-Path $PSScriptRoot 'Start-Passport-Hidden.vbs'
foreach ($path in @($node, $bridge, $launcher, $wscript)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "File missing: $path" }
}

$argvPath = Join-Path $env:USERPROFILE '.vscode\argv.json'
$hasArgv = Test-Path -LiteralPath $argvPath -PathType Leaf
$argvText = if ($hasArgv) { [IO.File]::ReadAllText($argvPath) } else { '{}' }
$argv = ConvertFrom-Json -InputObject $argvText -AsHashtable
if ($argv -isnot [System.Collections.IDictionary]) { throw 'VS Code argv.json must contain a JSON object.' }

$setting = 'remote-debugging-port'
$backup = $null
if ($argv.Contains($setting)) {
    $configured = $argv[$setting]
    $portNumber = 0
    if ($configured -isnot [string] -or -not [int]::TryParse($configured, [ref] $portNumber) -or
        $portNumber -lt 1024 -or $portNumber -gt 65535) { throw 'VS Code already has a nonstandard remote debugging port.' }
    if ($PSBoundParameters.ContainsKey('DevToolsPort') -and $portNumber -ne $DevToolsPort) {
        throw "VS Code already uses port $portNumber. Omit -DevToolsPort to use it."
    }
    $DevToolsPort = $portNumber
} else {
    $opening = [regex]::Match($argvText, '\A(?:\s+|//[^\r\n]*|/\*[\s\S]*?\*/)*\{')
    if (-not $opening.Success) { throw 'Cannot find the start of the VS Code argv.json object.' }
    $newline = if ($argvText.Contains("`r`n")) { "`r`n" } else { "`n" }
    $comma = if ($argv.Count) { ',' } else { '' }
    $updated = $argvText.Insert($opening.Length, "$newline`t`"$setting`": `"$DevToolsPort`"$comma")
    $check = ConvertFrom-Json -InputObject $updated -AsHashtable
    if ($check[$setting] -ne [string]$DevToolsPort -or $check.Count -ne ($argv.Count + 1)) {
        throw 'Validation of the proposed VS Code startup setting failed.'
    }

    $bom = $false
    if ($hasArgv) {
        $bytes = [IO.File]::ReadAllBytes($argvPath)
        $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 239 -and $bytes[1] -eq 187 -and $bytes[2] -eq 191
        $backup = "$argvPath.bak-ai-passport-$(Get-Date -Format 'yyyyMMdd-HHmmssfff')"
        [IO.File]::Copy($argvPath, $backup)
    } else {
        [IO.Directory]::CreateDirectory((Split-Path $argvPath)) | Out-Null
    }
    $temporary = "$argvPath.$([guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temporary, $updated, [Text.UTF8Encoding]::new($bom))
    [IO.File]::Move($temporary, $argvPath, $true)
}

$logDir = Join-Path $env:LOCALAPPDATA 'AI-Passport'
[IO.Directory]::CreateDirectory($logDir) | Out-Null
$logFile = Join-Path $logDir 'bridge.log'
$bridgeArguments = "//B //Nologo `"$launcher`" `"$node`" `"$bridge`" --device-ip $DeviceIP" +
    " --devtools-port $DevToolsPort --log-file `"$logFile`""
if ($PythonPath) { $bridgeArguments += " --python `"$PythonPath`"" }

$taskName = 'AI Passport Bridge'
$taskPath = '\'
$currentTask = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath -ErrorAction SilentlyContinue
if ($currentTask) {
    $oldAction = $currentTask.Actions[0]
    $oldProgram = [IO.Path]::GetFileName($oldAction.Execute)
    $knownBridge = $oldProgram -in @('node.exe', 'wscript.exe', 'cmd.exe') -and
        $oldAction.Arguments -match 'passport-bridge\.cjs.*AI-Passport\\bridge\.log'
    $oldLauncher = $oldProgram -eq 'powershell.exe' -and
        $oldAction.Arguments -match 'Start-Passport\.ps1.*AI-Passport\\bridge\.log'
    $batchLauncher = $oldProgram -eq 'cmd.exe' -and $oldAction.Arguments -match '^/d /s /c ""[^"\r\n]+\\Start-Passport\.cmd" '
    if ($currentTask.Actions.Count -ne 1 -or -not ($knownBridge -or $oldLauncher -or $batchLauncher)) {
        throw 'A different scheduled task already uses the AI Passport Bridge name.'
    }
}
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $wscript -Argument $bridgeArguments -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval ([TimeSpan]::FromMinutes(1))
Register-ScheduledTask -TaskName $taskName -TaskPath $taskPath -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings -Description 'Starts AI Passport Copilot Bridge at sign-in' -Force | Out-Null
$saved = Get-ScheduledTask -TaskName $taskName -TaskPath $taskPath
if ($saved.Actions[0].Execute -ne $wscript -or $saved.Actions[0].Arguments -ne $bridgeArguments -or
    $saved.Triggers[0].CimClass.CimClassName -ne 'MSFT_TaskLogonTrigger') {
    throw 'Windows logon task could not be verified.'
}

# Remove only startup entries belonging to the old AI Passport installers.
$startup = [Environment]::GetFolderPath('Startup')
if ($startup) {
    $shortcutPath = Join-Path $startup 'AI Passport Bridge.lnk'
    if (Test-Path -LiteralPath $shortcutPath -PathType Leaf) {
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutPath)
        if ($shortcut.TargetPath -eq $wscript -and $shortcut.Arguments -match 'Start-Passport-Hidden\.vbs.*passport-bridge\.cjs') {
            Remove-Item -LiteralPath $shortcutPath
        }
    }
}
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$oldRun = (Get-ItemProperty -LiteralPath $runKey -ErrorAction SilentlyContinue).'AI Passport Bridge'
if ($oldRun -match 'Start-Passport-Hidden\.vbs.*passport-bridge\.cjs.*--wait-for-vscode') {
    Remove-ItemProperty -LiteralPath $runKey -Name 'AI Passport Bridge'
}
$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and $_.CommandLine.Contains($bridge) -and $_.CommandLine.Contains($logFile)
}
if (-not $running) { Start-ScheduledTask -TaskName $taskName -TaskPath $taskPath }

Write-Output "Automatic bridge enabled for $DeviceIP. VS Code port: $DevToolsPort."
if ($backup) { Write-Output "VS Code startup setting backup: $backup" }
Write-Output "Windows logon task: $taskPath$taskName"
Write-Output "Bridge log: $logFile"
