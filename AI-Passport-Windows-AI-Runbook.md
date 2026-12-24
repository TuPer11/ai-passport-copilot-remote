# AI Passport Windows 桥接安装与修复手册

适用于随项目交付的 AI Passport 独立桥接 **v1.0.3**。本文面向操作本机的 AI 助手，覆盖新装、设备发现、重启后断连和弹窗故障。2026 年 12 月 24 日在 Windows 真机上的安装和修复记录见末节。

## 交给 AI 的任务

> 按本手册安装或修复 AI Passport Windows 桥接。先检查现有安装、设备地址、端口和启动任务，使用项目自带的发布包。保持程序源码和固件原样。完成后说明设备 TCP 连接、登录自动启动和 VS Code 聊天同步各自的验证结果。

## 找到安装包和正确的入口

- 本文随独立 Windows 桥接发布包 `ai-passport-pc-bridge-v1.0.3.zip` 提供；解压后的 `ai-passport-pc-bridge-v1.0.3` 目录即安装目录，包内文件与本手册位于同一目录。用户说明见 [README.md](README.md)。
- 运行条件是 Windows 10/11、Node.js 22 或更新版本。原版自动启动配置脚本需要 PowerShell 7（`pwsh`）。设备和电脑需要在同一局域网。语音识别的 Python 和模型是可选项，可按需配置。
- 登录时的原版启动链路是 **任务计划程序 → `wscript.exe` → `Start-Passport-Hidden.vbs` → `node.exe passport-bridge.cjs`**。配置脚本负责设置 VS Code 调试端口、登记当前用户的登录任务并启动任务。VBScript 用 `WScript.Shell.Run(..., 0, True)` 隐藏 Node 窗口，并等到桥接进程结束后才退出。[注册任务的脚本](Enable-PassportAutoStart.ps1) · [无窗口启动脚本](Start-Passport-Hidden.vbs)
- `Start-Passport.cmd` 和 `Start-Passport.ps1 -DeviceIP ...` 是前台入口。关闭承载它们的终端会停止该实例。`-Discover` 只找设备并打印 IP，找到后退出发现，再启动正式桥接。

## 正常安装

1. 在当前 Windows 桌面用户的会话中执行。先查同名任务、已安装目录和监听端口，避免两个桥接同时抢端口。尤其检查以前装过的 AI Passport VS Code 扩展、启动文件夹快捷方式、注册表启动项和手动启动的 Node 实例。端口已占用时，先用 PID 和命令行确认进程归属。
2. 把发布包解压到固定目录，例如 `%LOCALAPPDATA%\AI-Passport\bridge`。已存在的目录先核对版本和文件哈希。安装目录要让 **实际登录任务** 能读取，见下文的登录环境故障处理。
3. 在安装目录运行下列检查。两项测试通过代表模拟流程正常，真机还需要单独验证。

   ```powershell
   node --version
   pwsh --version
   node --test .\bridge.test.cjs
   ```

4. 用设备屏幕、路由器已连接设备列表或发现日志确认设备 IPv4。设备显示「正在寻找电脑端」时，可在电脑端短时运行发现命令。收到 `发现设备广播 <IP>` 后按 **Ctrl+C** 结束，释放 UDP 端口。没有广播时参考下文。

   ```powershell
   pwsh -File .\Start-Passport.ps1 -Discover
   ```

5. 从固定安装目录运行原版脚本。提示时输入已经确认的真实设备地址。脚本会保留已有的有效 VS Code 调试端口，或备份原 `%USERPROFILE%\.vscode\argv.json` 后写入默认端口 `27183`。

   ```powershell
   $deviceIp = Read-Host '已确认的 AI Passport IPv4'
   pwsh -File .\Enable-PassportAutoStart.ps1 -DeviceIP $deviceIp
   ```

6. 查看 `AI Passport Bridge` 任务、两个监听端口和连接日志。要验证聊天同步，打开 VS Code 的 Copilot 聊天面板。VS Code 在写入调试端口前已经运行时，保存工作后完整退出并重新打开。设备能先连到电脑，聊天面板打开并可读取后才会同步聊天。

## 查询运行状态

在能读取当前 Windows 会话的 PowerShell 中执行。任务结果 `267009`（`0x41301`）表示任务正在运行。

```powershell
$task = Get-ScheduledTask -TaskName 'AI Passport Bridge' -TaskPath '\'
$task | Select-Object TaskName, State
$task.Actions | Format-List Execute, Arguments, WorkingDirectory
$task.Principal | Format-List UserId, LogonType, RunLevel
$task.Triggers | Format-List UserId, Enabled
Get-ScheduledTaskInfo -TaskName 'AI Passport Bridge' -TaskPath '\' |
    Format-List LastRunTime, LastTaskResult

Get-NetUDPEndpoint -LocalPort 45678 -ErrorAction SilentlyContinue |
    Select-Object LocalAddress, LocalPort, OwningProcess
Get-NetTCPConnection -LocalPort 27182 -ErrorAction SilentlyContinue |
    Select-Object LocalAddress, LocalPort, RemoteAddress, State, OwningProcess
Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'AI-Passport\bridge.log') -Tail 25
```

用当前时间戳区分这次启动和历史日志。`27182` 上来自目标设备 IP 的 `Established` 连接，加上新出现的「AI Passport 已连接」，可以确认真机已连接。聊天同步另看「已连接 VS Code Copilot 聊天」，或在打开的聊天面板与设备上直接核对内容。

## 修复设备一直显示「正在寻找电脑端」

1. 核对设备和电脑当前的 Wi‑Fi 以及实际 IPv4。电脑连到访客网络、设备连到不同网段、无线客户端之间被隔离，都可能让广播到不了电脑。电脑网卡地址也可能在重启后变化。
2. 如果没有桥接在监听，用 `-Discover` 观察约 20–30 秒。同时检查 Windows 当前网络类别和防火墙；公用网络默认会拦截入站连接。能获取路由器上的设备地址时，可与实机发现包交叉核对。
3. 如果程序收不到广播，但需要判断网卡是否收到，可在用户授权的管理员会话里用 Windows `pktmon`。先检查 `pktmon status` 和 `pktmon filter list`，确认没有别人的捕获或筛选器，再在临时目录做一次约 20 秒的定向捕获。

   ```powershell
   $trace = Join-Path $env:TEMP ('ai-passport-' + [guid]::NewGuid() + '.etl')
   $decoded = [IO.Path]::ChangeExtension($trace, '.txt')
   pktmon filter add AIPassportDiscover -d IPv4 -t UDP -i 255.255.255.255 -p 45678
   if ($LASTEXITCODE -ne 0) { throw '未能添加发现筛选器' }
   try {
       pktmon start --capture --comp nics --pkt-size 128 --file-name $trace --file-size 5
       if ($LASTEXITCODE -ne 0) { throw '未能开始捕获' }
       try { Start-Sleep -Seconds 20 }
       finally { pktmon stop }
       pktmon etl2txt $trace --out $decoded --brief --hex
       Select-String -LiteralPath $decoded -Pattern '45678|AIP-COPBridge-DISCOVER-V1'
   } finally {
       # pktmon 的 remove 会清除全部筛选器。仅在确认列表仍只有本次筛选器时执行。
       pktmon filter list
   }
   ```

   记录发向 `255.255.255.255:45678` 的报文源 IP，并核对发现协议 `AIP-COPBridge-DISCOVER-V1`。确认只剩本次筛选器后运行 `pktmon filter remove`，并清理本次生成的临时捕获文件。发现包没到网卡时，先排查设备联网和局域网隔离，调整 Windows 防火墙无法让网卡收到上游拦掉的包。

4. 网卡收到、Node 没收到时，检查有效入站规则是否匹配实际网卡、网络类别、`node.exe` 路径和设备源地址。管理员放行时，以用户授权和当前可信网络为准。同一条规则在不同网络类别下的效果可以不同。

   | 入站用途 | 范围 |
   | --- | --- |
   | UDP `45678` 发现广播 | 指定实际 Node 可执行文件、网卡、当前网络类别和已确认的设备源 IP。规则的本地地址允许广播，例如 `-LocalAddress Any`。设备发给 `255.255.255.255`，只填写电脑的单播 IP 会漏掉广播。 |
   | TCP `27182` 设备连接 | 同样限定 Node、网卡、网络类别和设备源 IP。本地地址可限定为当前电脑 IPv4。 |
   | TCP `27183` VS Code | 本机调试端口，从 `127.0.0.1` 访问。无需为它创建局域网放行规则。 |

   Windows 网络类别是公用时也可能遇到本例的症状。今天在用户授权下只添加了限定单台设备和网卡的规则。切换网络、网卡或地址变化后，重新确认并更新受影响的配置和规则。

## 修复重启后桥接没起来

1. 对照 `LastBootUpTime`、任务 `LastRunTime`、日志最后一条启动信息、监听端口和当前桌面用户。如果重启后没有启动日志，先查启动方式。当天曾出现 `0x8007010B`（工作目录无效）和脚本启动失败，即使 AI 的交互 shell 对同一路径执行 `Test-Path` 返回正常。
2. **让同一个 Windows 登录任务做文件探测。** 临时保存任务原动作和启用状态。用同一任务身份写一份简短报告到双方可访问的临时目录，报告记录 `whoami`、`%LOCALAPPDATA%`、对实际安装目录和启动脚本执行的 `dir` 或 `Test-Path` 结果。探测结束即恢复原动作。这能区别「AI 看得到文件」和「登录任务看得到文件」。
3. 如果确认登录任务看不到文件，把原发布包和一次性解压脚本放到双方都能读写的用户临时目录，再由已确认身份的登录任务运行该脚本。脚本在任务自己的环境中创建固定安装目录、解压原包、校验 `passport-bridge.cjs` 和 `Start-Passport-Hidden.vbs`，将结果写回同一临时目录。遇到已存在且内容不同的安装，先保留文件并确认版本。成功后恢复正式任务动作，清理临时脚本、发布包副本和报告。
4. 恢复原版无窗口任务。保持当前用户的登录触发器和已确认的设备 IP、VS Code 端口、日志路径。若原版配置脚本识别不了一个历史 PowerShell 动作，可在核对这确实是 AI Passport 的任务后，用 `Set-ScheduledTask -Action` 更新这一个动作，保留触发器。原版动作使用绝对路径，并把固定安装目录作为工作目录。

   ```text
   程序   %SystemRoot%\System32\wscript.exe
   参数   //B //Nologo "<安装目录>\Start-Passport-Hidden.vbs" "<node.exe 的绝对路径>" "<安装目录>\passport-bridge.cjs" --device-ip <设备IPv4> --devtools-port <实际调试端口> --log-file "<用户本地应用目录>\AI-Passport\bridge.log"
   工作目录   <安装目录>
   触发器   当前用户登录
   ```

5. 用任务计划程序启动任务并检查真机重连。为验证系统自己能触发，可临时加一个近期的单次触发器，在确认只有自有的前台桥接占端口后结束该实例，让计划任务接管。核对新 PID、启动时间、`wscript.exe` 父进程和设备的 `Established` 连接，再移除单次触发器并确认登录触发器仍启用。用手工双击快捷方式只能证明快捷方式能手动运行。测试失败时，恢复上一条确认可工作的启动方式，并尽量让设备重新上线。

## 修复弹窗口或关闭终端后掉线

- 检查桥接 Node 的父进程与任务动作。父进程来自 CMD 或 PowerShell 前台入口时，关闭那个终端会结束前台桥接。装包时用 PowerShell 配置任务，日常运行由 `wscript.exe` 承担。
- 在安装文件已确认可被任务读取的前提下，切回上节的原版隐藏动作。重启桥接前确认监听进程身份，仅结束自己负责的旧实例。重连后核对 `wscript.exe`、`node.exe` 的 `MainWindowHandle` 为 `0`，并核对新建的真机 TCP 连接。
- 同一台电脑只保留一种有效的自动启动方式。待新方式和设备重连通过后，再移除已经确认属于同一桥接的旧快捷方式或启动项。

## 2026 年 12 月 24 日的操作和验收

| 阶段 | 实际结果 |
| --- | --- |
| 安装发布包 | 安装独立桥接 v1.0.3，核对关键文件哈希，`node --test .\bridge.test.cjs` 两项通过。 |
| 设备找不到电脑 | 普通 UDP 发现没有收到广播。网卡定向捕获找到了设备源地址，修正入站规则后真机建立 TCP 连接。 |
| 重启复现 | 旧的登录快捷方式曾手动启动成功，但用户实际重启后桥接没运行。由登录任务自身探测，确认它看不到原来的安装目录。 |
| 修复登录环境 | 由任务上下文重新落盘并校验发布包，确认了 `argv.json` 中的调试端口。Windows 单次定时触发实际拉起桥接，真机重连成功，保留登录触发器。 |
| 恢复无窗口方式 | 任务切回原版 `wscript.exe + Start-Passport-Hidden.vbs`。两进程没有主窗口，任务运行中，设备 TCP 连接已建立。切回原版动作后未再次重启电脑。 |
| 聊天与语音 | 当天较早的日志曾记录连接 VS Code Copilot 聊天。最后一次无窗口切换以设备连接为验收，聊天同步和实体设备录音未在该次复测。 |

交付给用户时，报告安装目录、任务动作、真机 TCP 连接、聊天同步和登录验证结果。把「手动启动、计划触发、实际重启」各自测过哪一步写清楚。
