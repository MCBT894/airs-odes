# 风雅颂开发计划

调研日期为 2026 年 12 月 7 日。

## GitHub 开源方案

| 方案 | 许可证 | 决策 |
| --- | --- | --- |
| [Mozilla PDF.js](https://github.com/mozilla/pdf.js) | Apache-2.0 | 采用其渲染、缩略图和 PDF 批注读取能力。后续可在画布上增加文字层实现选择与搜索。 |
| [pdf-lib](https://github.com/Hopding/pdf-lib#limitations) | MIT | 用于导出页面旋转、排序及批注。现有正文编辑和加密文档支持需单独评估。 |
| [Tesseract.js](https://github.com/naptha/tesseract.js) | Apache-2.0 | 用 Web Worker 对当前页的位图离线识别，随包分发简中和英文模型。 |
| [OCRmyPDF](https://github.com/ocrmypdf/OCRmyPDF) | MPL-2.0 | 可搜索 PDF、批量任务和图像预处理的参考，集成前评估桌面分发依赖和任务取消。 |
| [MuPDF](https://github.com/ArtifexSoftware/mupdf) | AGPL-3.0 或商业授权 | 可评估原生性能和高级 PDF 能力，集成前审查再分发条件。 |
| [SumatraPDF](https://github.com/sumatrapdfreader/sumatrapdf) | (A)GPLv3，部分代码为 BSD | 参考轻量阅读与导航交互，定位以 Windows 阅读器为主。 |
| [Stirling PDF](https://github.com/Stirling-Tools/Stirling-PDF) | Open-core，子组件见仓库许可 | 参考批量 PDF 工具覆盖范围。 |
| [Electron](https://www.electronjs.org/docs/latest/tutorial/security) 和 [electron-builder](https://www.electron.build/docs/features/auto-update/) | MIT | 将本地 Web 界面打包为桌面应用，由 GitHub Releases 分发。签名更新作为独立里程碑验收。 |

## 里程碑与验收

1. **0.1 阅读与编辑预览**。PDF.js 渲染、缩略图、翻页与缩放。添加区域高亮和便签、旋转与换序、导出副本。简中与英文单页 OCR，导出文字。验证输出页序、方向、批注类型及中文内容。
2. **0.2 阅读与批注增强**。增加可选择文字层、搜索、大纲、缩略图缓存、撤销/重做以及已有批注编辑。用文本型、扫描型、包含 CJK 字体和非零旋转的 PDF 验证。
3. **0.3 OCR 与页面编辑扩展**。增加可取消的多页队列、扫描方向与倾斜处理、可搜索 PDF 导出。再扩展合并、拆分、删除及插入页面。用页框、旋转、表单及书签样例做导出与互操作验收。
4. **正式发行**。验证 macOS、Windows、Linux 安装和卸载。配置 macOS Developer ID 签名与公证、Windows Authenticode 签名和签名更新清单。接入显式下载与安装的应用内更新，验证从上一个正式版本升级以及更新失败时能够继续使用。

## 发行流程

CI 验证测试和前端构建。推送版本与 `package.json` 相符的 `v*` 标签时，`Desktop packages` 工作流会在三种操作系统全部打包成功后发布 GitHub 预发行版及 SHA-256 校验文件。也可在主分支手动运行工作流，填写已有的版本标签，从该标签重新打包和发布。标签留空时，仅在 Actions 中保存构建产物。首批矩阵是 macOS Apple Silicon、Windows x64 和 Linux x64。正式自动更新需要签名凭据和两版真实签名包完成升级验证。
