# 风雅颂开发计划

调研日期为 2026 年 12 月 7 日。

## GitHub 开源方案

| 方案 | 许可证 | 决策 |
| --- | --- | --- |
| [Mozilla PDF.js](https://github.com/mozilla/pdf.js) | Apache-2.0 | 用于渲染、缩略图、批注读取和可选择文字层。 |
| [pdf-lib](https://github.com/Hopding/pdf-lib#limitations) | MIT | 用于导出页面旋转、排序、批注及 OCR 文字层。现有正文编辑和加密文档支持需单独评估。 |
| [Tesseract.js](https://github.com/naptha/tesseract.js) | Apache-2.0 | 用可复用的 Web Worker 离线识别扫描页，随包分发简中和英文模型。 |
| [Microsoft MarkItDown](https://github.com/microsoft/markitdown) | MIT | 参考其面向内容的 Markdown 输出。风雅颂使用现有 PDF 文字与本地 OCR 结果生成 Markdown。 |
| [OCRmyPDF](https://github.com/ocrmypdf/OCRmyPDF) | MPL-2.0 | 可搜索 PDF、批量任务和图像预处理的参考，集成前评估桌面分发依赖和任务取消。 |
| [MuPDF](https://github.com/ArtifexSoftware/mupdf) | AGPL-3.0 或商业授权 | 可评估原生性能和高级 PDF 能力，集成前审查再分发条件。 |
| [SumatraPDF](https://github.com/sumatrapdfreader/sumatrapdf) | (A)GPLv3，部分代码为 BSD | 参考轻量阅读与导航交互，定位以 Windows 阅读器为主。 |
| [Stirling PDF](https://github.com/Stirling-Tools/Stirling-PDF) | Open-core，子组件见仓库许可 | 参考批量 PDF 工具覆盖范围。 |
| [Electron](https://www.electronjs.org/docs/latest/tutorial/security) 和 [electron-builder](https://www.electron.build/docs/features/auto-update/) | MIT | 将本地 Web 界面打包为桌面应用，由 GitHub Releases 分发。签名更新作为独立里程碑验收。 |

## 里程碑与验收

1. **0.1 阅读与编辑预览**。PDF.js 渲染、缩略图、翻页与缩放。添加区域高亮和便签、旋转与换序、导出副本。简中与英文单页 OCR，导出文字。验证输出页序、方向、批注类型及中文内容。
2. **0.2 文字层与整本 OCR**。增加选择文字和批注、可停止的多页识别、可搜索 PDF 与 Markdown 导出。用中英文扫描样例验证校订文字回写，并用 120 页样例验证停止后继续识别。
3. **0.2.1 缩放与大纲**。增加捏合与组合键滚轮缩放，支持从所选文字创建大纲、拖拽调整层级和顺序，并将结构写入 PDF。
4. **0.2.2 批注模式**。统一高亮、便签和绘图工具，支持从整份文档的批注列表跨页定位。新增线条、圆框和方框可随 PDF 副本导出。
5. **0.2.3 连续阅读与批注工具**。支持按需渲染的连续滚动、跨页文字高亮、五色高亮与键盘删除。选区、高亮和形状工具使用图标按钮。
6. **0.3 阅读与页面编辑扩展**。增加应用内搜索、撤销与重做、编辑已有批注的文字和几何、扫描纠偏。再扩展合并、拆分、删除与插入页面。用页框、旋转、表单和书签样例做互操作验收。
7. **正式发行**。验证 macOS、Windows、Linux 安装和卸载。配置 macOS Developer ID 签名与公证、Windows Authenticode 签名和签名更新清单。接入显式下载与安装的应用内更新，验证从上一个正式版本升级以及更新失败时能够继续使用。

## 发行流程

CI 验证测试和前端构建。推送版本与 `package.json` 相符的 `v*` 标签时，`Desktop packages` 工作流会在三种操作系统全部打包成功后发布 GitHub 预发行版及 SHA-256 校验文件。也可在主分支手动运行工作流，填写已有的版本标签，从该标签重新打包和发布。标签留空时，仅在 Actions 中保存构建产物。

从 v0.8.0 起，macOS 的 arm64、x64 在同一次打包中生成共用的 `latest-mac.yml`，两份 ZIP 均需发布对应的 `.blockmap`。Windows x64 需发布 NSIS 安装包、对应的 `.blockmap` 和 `latest.yml`。Linux x64 的 AppImage 含内嵌分块信息，另需发布 `latest-linux.yml`。保留旧版的分块文件，以便客户端从旧版本升级。

发布验收应测试从旧版缓存增量下载、缓存缺失时完整下载、校验失败拒绝安装、多窗口未保存时阻止重启，以及手动恢复已推迟的安装。Mac 预览版只在访达中定位校验后的 ZIP。正式自动安装需要配置 Developer ID 签名和公证，再用两版真实签名包完成升级验证。
