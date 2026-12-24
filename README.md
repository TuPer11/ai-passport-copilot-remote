# AI Passport · Copilot 遥控器 · Windows 独立桥接 v1.0.3

AI Passport 玩法「Copilot 遥控器」的电脑端独立桥接：通过 AI Passport 的 Wi-Fi 协议连接设备，再读取本机 VS Code 的 Copilot 聊天面板。无需安装 VS Code 扩展，继续使用 VS Code 中已有的 Copilot 会话和权限设置。

- 玩法固件与说明见 AI Passport 社区（作品 slug：`copilot`）。
- 详细安装、修复与排障步骤见 [AI-Passport-Windows-AI-Runbook.md](AI-Passport-Windows-AI-Runbook.md)。

## 下载发布包

发布包（含 SenseVoice 语音模型，约 153 MB）不放在 Git 仓库中，请到 Releases 下载：

<https://github.com/TuPer11/ai-passport-copilot-remote/releases/latest>

下载 `ai-passport-pc-bridge-v1.0.3.zip` 后解压到固定目录（例如 `%LOCALAPPDATA%\AI-Passport\bridge`），再按下方步骤或手册安装。仓库中的源码与发布包内文件一致（不含 `models/` 目录）。

## 连接

### 随 VS Code 自动连接

先将发布包解压到固定目录。在同一局域网启动设备，在解压目录执行 `pwsh -File .\Start-Passport.ps1 -Discover` 查看设备地址，按 **Ctrl+C** 退出查找。然后运行以下命令，将示例地址替换为设备实际地址。

```powershell
pwsh -File .\Enable-PassportAutoStart.ps1 -DeviceIP 192.168.1.100
```

脚本备份当前 VS Code 启动配置，添加本机调试端口，并登记当前用户的 Windows 登录任务 `AI Passport Bridge`。Windows 登录后会在后台无窗口启动桥接，设备可以先连上电脑。保存工作后从菜单选择 **文件 → 退出**，再正常打开 VS Code 和 Copilot 聊天。以后从任务栏、项目文件夹或命令行照常打开 VS Code 即可。登录任务引用当前解压目录，移动目录后需重新执行配置脚本。

自动启动日志位于 `%LOCALAPPDATA%\AI-Passport\bridge.log`。在 Windows「任务计划程序 → 任务计划程序库」中可查看或禁用 `AI Passport Bridge`。设备地址变化后可重新执行配置脚本更新地址，下次启动桥接时生效。

从已有版本升级时，在新版解压目录重新执行配置脚本，必要时注销并重新登录 Windows，使旧桥接退出并从新目录启动。v1.0.2 会把旧版的注册表启动项或启动文件夹快捷方式迁移到任务计划程序。

### 手动连接

也可双击 `Start-Passport.cmd` 并输入设备 IPv4 地址。手动启动需要 Node.js 已加入 Windows `PATH`。若登录任务已经在运行，使用现有的桥接即可。

1. 使用 Node.js 22 或更新版本。让电脑和设备连接同一个局域网。
2. 已知设备 IP 可跳到下一步。查 IP 时，在本目录执行 `pwsh -File .\Start-Passport.ps1 -Discover`，看到设备广播后按 **Ctrl+C** 退出查找。
3. 保存 VS Code 工作后，从菜单选择 **文件 → 退出**。在 PowerShell 用本机调试端口启动平时使用的 VS Code，再运行桥接。命令中的 `Code.exe` 路径和设备地址按实际情况填写。

   ```powershell
   code --remote-debugging-port=27183
   pwsh -File .\Start-Passport.ps1 -DeviceIP 192.168.1.100
   ```

4. 在打开的 VS Code 窗口进入 **Copilot 聊天**。终端显示「已连接 VS Code Copilot 聊天」和「AI Passport 已连接」后即可使用。Windows 首次提示防火墙访问时，只在你使用的专用网络允许访问。设备使用 UDP `45678` 和 TCP `27182`，桥接读取 VS Code 的本机调试端口 `127.0.0.1:27183`。

`Start-Passport.ps1` 只启动独立桥接。手动模式下，多个 VS Code 窗口同时开启时，用 `-WindowTitle` 指定窗口标题中的一段唯一文字。结束前台桥接时在终端按 **Ctrl+C**。前台和后台桥接共用端口，运行其中一个即可。

## 设备操作

| VS Code 操作或状态 | AI Passport 表现 |
| --- | --- |
| Copilot 开始处理、生成回复、完成或出错 | 更新状态并显示当前回复 |
| 默认权限下 VS Code 显示工具审批 | 显示对应审批卡。`↑` 允许当前操作，`↓` 跳过当前操作 |
| 在电脑上允许、跳过或关闭审批 | 设备撤掉同一张卡。如果还有下一项审批，设备会显示下一张卡 |
| 全部允许模式自动放行工具 | 继续显示运行和回复，自动放行的操作没有设备审批卡 |
| 聊天面板提供「保留」和「撤销」 | `↑` 保留、`↓` 请求撤销。若 VS Code 再弹出撤销确认，需在电脑处理 |
| 聊天页按 `OK` | 按一次开始录音，再按一次识别并发送给当前聊天 |

如果默认权限下已经弹出一张审批卡，再切换到「全部允许」，VS Code 仍会等待这笔旧审批处理。点击允许或跳过后，设备会撤回对应卡片。

VS Code 关闭后，设备仍可显示「桥连成功」，表示电脑的后台桥接仍然在线。重新打开 VS Code 和 Copilot 聊天后，状态同步自动恢复。

## 语音输入（可选）

用 Python 3.11/3.12 安装 `sherpa-onnx` 和 `numpy`。已有本地模型时可沿用。语音识别使用 `models\sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17\`（SenseVoiceSmall，约 228MB，输出标点与数字规范化）。SenseVoice 模型来自 Alibaba Group 的 [SenseVoiceSmall](https://www.modelscope.cn/models/iic/SenseVoiceSmall)。模型适用 [FunASR 模型许可](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)。

```powershell
py -3.12 -m pip install sherpa-onnx==2.0.4 numpy
py -3.12 .\speech.py --check
```

如果电脑装有多个 Python 版本，通过启动脚本的 `-PythonPath` 指定装好依赖的 `python.exe`。桥接在本机识别录音，聊天输入框已有草稿时会要求检查输入框。

桥接读取 VS Code 1.132.1 的聊天界面结构。使用时保持目标聊天面板打开，打开其他会话时设备跟随当前聊天。若遇到当前版本无法识别的审批按钮，可直接在电脑处理。独立桥接只接收指定设备 IP 的 Wi-Fi 连接。

## 测试

```powershell
node --test .\bridge.test.cjs
```

真机已验证普通启动 VS Code 后自动连接、设备允许审批、电脑允许后设备撤卡、全部允许模式无审批卡，以及设备按键保留和撤销文件改动。模拟设备测试还覆盖过期审批、重连、回复和语音消息转发。语音模型已验证可加载，实体设备的录音到转写仍待联测。