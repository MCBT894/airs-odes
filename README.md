# 风雅颂 · Airs & Odes

风雅颂是一款本地 PDF 阅读器。英文名 Airs & Odes 取意《诗经》中的风与颂。界面以纸白、墨绿和朱砂为主，中央阅读区两侧是缩略图与文档工具。

## 预览版功能

- 打开或拖入 PDF，使用缩略图、箭头、缩放和适页功能浏览。
- 拖拽添加区域高亮，点击添加便签。新建批注会随副本导出为 PDF 批注。
- 旋转当前页、调整页序，导出新的 PDF 文件。
- 离线识别当前页的简体中文或英文，校订识别结果并导出 UTF-8 文字。应用随包携带 OCR 模型。
- 在应用内打开版本下载页，通过 GitHub Releases 手动安装新版本。

首版支持未加密 PDF。OCR 导出为文本，页面编辑覆盖旋转和排序。PDF 正文、数字签名和表单的编辑列入后续评估。导出使用新文件，原 PDF 保持原样。

## 从源码运行

需要 Node.js 24 和 pnpm 11.25.0。

```sh
pnpm install --frozen-lockfile
pnpm start
```

`pnpm dev` 启动浏览器开发预览，`pnpm test` 运行 PDF 导出回归测试，`pnpm package` 在当前系统生成本地安装包。

## 安装与开发计划

公开的预览安装包由 GitHub Actions 构建并上传到 Releases。预览包在 macOS 上没有 Developer ID 签名和公证，在 Windows 上没有 Authenticode 签名。发布流程、跨平台验收和签名自动更新见开发计划。 [GitHub Releases](https://github.com/MCBT894/airs-odes/releases) · [开发计划](docs/roadmap.md)

项目源码采用 [MIT](LICENSE) 许可，第三方组件沿用各自许可证，打包时附带 PDF.js、pdf-lib 与 OCR 依赖的许可文件。
