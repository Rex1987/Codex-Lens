# 第三方组件与许可

Codex Lens 的项目许可仅适用于作者有权许可的内容。Windows 发布包包含以下第三方运行组件，完整声明和许可随包提供。

| 组件 | Windows 发布包内的文件 | 随包许可 |
| --- | --- | --- |
| [Node.js v26.15.1](https://github.com/nodejs/node/tree/v26.15.1) | `runtime/node.exe` | `runtime/LICENSE.txt` |
| [Microsoft.Web.WebView2 1.0.4443.33](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4443.33) | `Microsoft.Web.WebView2.Core.dll`、`Microsoft.Web.WebView2.WinForms.dll`、`WebView2Loader.dll` | `third-party/WebView2/LICENSE.txt` 和 `third-party/WebView2/NOTICE.txt` |

应用使用系统提供的 .NET Framework 与 Edge WebView2 运行时。完整的 Edge WebView2 运行时不在 ZIP 内。

## 致谢

会话识别与账本去重的设计参考了 [Codex DragonGirl](https://github.com/InhamiRei/Codex-DragonGirl) 对 Codex 本地数据的处理思路。Codex Lens 为独立项目，未捆绑该项目的程序、角色或其他素材。
