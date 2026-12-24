# Codex Lens

在 Windows 桌面上看 Codex 用量。**这次提问用了多少 Token？当前对话还剩多少上下文？最近一周哪个模型用得最多？** 状态条和统计中心分别回答这些问题。

**[下载 Windows x64 版 · v0.2.1（38.6 MB）](https://github.com/Rex1987/Codex-Lens/releases/download/v0.2.1/CodexLens-0.2.1-Windows-x64.zip)**　·　[所有版本](https://github.com/Rex1987/Codex-Lens/releases)　·　[反馈问题](https://github.com/Rex1987/Codex-Lens/issues)

第三方工具，默认纯本地运行。无需向 Lens 提供密码、API Key 或登录文件。与 OpenAI 无隶属关系。

## 三步开始

1. 用自己的账号打开 Codex 桌面端，发一条消息，让电脑上有一条本地会话记录。
2. 下载上方的 **`CodexLens-0.2.1-Windows-x64.zip`**，右键选择「全部解压」。GitHub 页面上的 `Source code (zip)` 只含源码。
3. 打开解压后的文件夹，双击 **`CodexLens.exe`**。请保留旁边的 `src`、`runtime` 和 DLL 文件。首次打开会扫描本机已有的会话记录。

适用于 Windows 10 / 11 x64，需要 .NET Framework 4.8 和 [Microsoft Edge WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。压缩包自带 Node.js，日常使用无需安装开发工具。程序未做代码签名，下载后可按文末方法校验。

## 先看这几个地方

| 想知道什么 | 在哪里看 |
| --- | --- |
| 刚才这条提问用了多少 Token | 切到「状态条」，点击「本轮」，查看缓存输入、非缓存输入、输出、工具调用和耗时 |
| 当前对话离压缩还有多远 | 「统计中心 → 当前会话」查看上下文曲线和估算余量。能读取适用的压缩阈值时才显示这项估算 |
| 后台的长任务跑得怎么样 | 在「监控面板 → 任务」中点选会话将它锁定，点「已锁定」恢复自动跟随 |
| 哪些模型和项目用得最多 | 「模型分析」选择日期和来源，再点模型、项目、对话，展开某一轮查看提问摘要 |
| 某一天的消耗为什么特别高 | 在「用量日历」点选日期，切换对话、模型和项目。还可以看全年热力图和一天中的高峰时段 |
| 套餐还剩多少 | 「订阅额度」显示最近记录的额度和重置时间，留意快照时间 |

拖动浮窗左侧的点阵可以调整位置。右键系统托盘图标可以恢复窗口跟随、打开设置或退出。**关闭主窗口会收进托盘**，要完全停止运行，请选「退出 Codex Lens」。

## 三个容易混淆的数字

假设一条提问触发了三次模型请求，每次总用量分别是 2 万、2.5 万和 3 万 Token。以下是示例，实际数值取决于会话日志。

- **本轮消耗**合计 7.5 万 Token。一次提问可能触发多次请求，因此请求次数和官方消息数可以不同。
- **上下文占用**按最后一次请求的 3 万 Token 和当时的有效窗口估算。如果窗口是 10 万，约占 30%。压缩后占用可能下降，累计消耗仍会保留。
- **缓存命中率**是缓存输入占总输入的比例。缓存已经包含在输入中，推理已包含在输出中，计算总量时不会再加一次。

模型分析可以分开看主任务、子代理、自动审核和桌面辅助。生成标题、摘要等后台操作也可能使用模型。有些记录只表明模型运行过，缺少可靠的 Token 明细，Lens 会标为「Token 未知」，不计入总量。

## 数据和隐私

| 模式 | 什么时候联网查询账号 |
| --- | --- |
| **纯本地（默认）** | 不发起账号查询。额度来自本机日志，其他设备上的使用可能暂时看不到 |
| **智能刷新（可选）** | 查看额度时，如果缺少快照、快照超过 5 分钟或已到重置时间，尝试通过本机已登录的官方 Codex CLI 查询。官方历史用量需手动点击，成功后缓存 30 分钟 |

- 数据来自当前 Windows 用户的 `%USERPROFILE%\.codex`，设置了 `CODEX_HOME` 时优先使用该目录。默认目录下还会读取本机 Codex 桌面辅助日志。Lens 不修改原始会话，不上传对话正文。
- 本机统计取决于现存日志，日志被清理、轮转或客户端格式变化都可能影响结果。**同一个数据目录用过多个账号时，历史用量可能混合**。智能查询使用官方 CLI 当前登录的账号。
- 界面可能显示对话标题、项目名称和提问摘要。分享截图前请遮挡私人内容。反馈问题时，请勿附上登录凭据或完整日志。

## 常见问题

**打开后没有数据怎么办？**  
确认本机 Codex 里已完成过一次本地请求，再到「设置 → 重新检查日志」。如果使用自定义目录，检查 Lens 启动时能否读取相同的 `CODEX_HOME`。

**切换对话后，状态条没跟上怎么办？**  
先检查是否锁定了任务。多个窗口同时打开时，客户端保存的页面状态可能滞后。可以在「当前会话」下拉框手动选定目标。数据按请求写入日志的时间更新，不会逐字跳动。

**怎么更新或卸载？**  
从托盘完全退出，将新版解压到新目录。卸载时移除程序文件夹即可。若要同时清除设置和 WebView2 缓存，可以移除 `%LOCALAPPDATA%\CodexLensShare`。请保留存放 Codex 会话的 `.codex` 目录。

## 使用许可

Codex Lens 由 [Rex1987](https://github.com/Rex1987) 维护，采用 **[Sustainable Use License 1.0](LICENSE)（SUL-1.0）**。项目公开源码，允许以下用途。

- **个人和企业内部**可以免费使用，也可以按自己的需要修改。例如，公司员工可以在开发商业项目时用 Lens 查看自己的 Codex 消耗。
- **对外分享**原版、修改版或其中的代码，须同时满足免费和非商业目的。请附上完整许可，保留原有声明，在修改版中显著标明已作修改。
- **不允许**直接转卖、换名收费分发，或把 Lens 本身作为付费服务提供给第三方。免费提供也需要符合非商业目的。

上述中文说明方便快速了解使用范围，完整条款见 [LICENSE](LICENSE)。协议采用 [SPDX 收录的 SUL-1.0 文本](https://spdx.org/licenses/SUL-1.0.html)，可参阅 [n8n 的许可说明](https://github.com/n8n-io/n8n-docs/blob/main/docs/n8n-community-license/README.md)。第三方组件沿用各自许可，见 [第三方声明](THIRD_PARTY_NOTICES.md)。

## 校验下载与查看源码

在下载目录打开 PowerShell，运行以下命令。

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath .\CodexLens-0.2.1-Windows-x64.zip).Hash
```

v0.2.1 的 SHA-256 应为 `BF7894CD71A5ED2E9F3D37D5FF7DAC06EB9D1C75F1E0FC30084DC588DEEAFFE8`。

<details>
<summary>开发者查看源码、测试和重建方法</summary>

仓库中的 [src](src) 与发布包中的源码一致。发布包另含 Node.js 26.15.1 x64、WebView2 SDK 1.0.4443.33 的运行组件及相应许可文件。

| 文件 | 作用 |
| --- | --- |
| [Lens.cs](src/Lens.cs) | Windows 窗口、托盘菜单和 WebView2 宿主 |
| [lens.html](src/lens.html) | 统计中心、状态条和监控面板 |
| [ledger.cjs](src/ledger.cjs) | 会话定位、增量解析和跨文件去重 |
| [auxiliary.cjs](src/auxiliary.cjs) | 桌面辅助用量与运行记录 |
| [service.cjs](src/service.cjs) | 数据采集、缓存和可选账号查询 |

重建时先解压同版本 Windows 发布包，保留根目录的 DLL 和 `runtime`。如果修改了仓库源码，用修改后的 `src` 替换解压目录中的同名目录。退出 Lens，在解压目录使用 PowerShell 7 运行以下命令。

```powershell
.\src\build.ps1
```

构建脚本会先运行自动测试并检查界面脚本，然后调用系统的 .NET Framework C# 编译器。只运行测试可使用 `.\runtime\node.exe --no-warnings --test .\src\tests.cjs`。

</details>
