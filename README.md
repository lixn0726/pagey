# Pagey

轻量、原生、离线优先的 macOS 多格式文档与文本查看/编辑器。

基于 **Go + WKWebView** 构建（前端产物通过 `go:embed` 内嵌为单二进制），无需臃肿的 Electron 运行时，支持 **Apple Silicon (arm64)** 与 **Intel (x86_64)**（macOS 13.0+）。

> 前往 [Releases](https://github.com/lixn0726/pagey/releases) 下载最新版本 `Pagey.dmg`。

---

## 支持格式

| 格式 | 扩展名 | 能力概述 |
| :--- | :--- | :--- |
| **Markdown** | `.md`, `.markdown` | 所见即所得实时预览、源码模式、双栏对照、大文件虚拟滚动、离线 Mermaid 图表、本地/剪贴板图片 |
| **Excel** | `.xlsx` | 工作表读写、单元格样式（字体/颜色/填充/边框/对齐/数字格式）、合并单元格、冻结窗格、列宽、公式与排序，回写保留原样式 |
| **Word** | `.docx` | 段落样式/对齐/列表/行距、富文本格式（粗体/斜体/下划线/删除线/字号/颜色）、分隔线与表格，就地更新 `word/document.xml` |
| **CSV** | `.csv` | 轻量纯文本表格编辑、行列增删、自适应列宽与排序 |
| **YAML** | `.yaml`, `.yml` | 语法高亮、结构校验、格式化 |
| **JSON** | `.json` | 语法高亮、校验、无损格式化/压缩、嵌套转义 JSON 逐层下钻与回写 |
| **JSONL** | `.jsonl`, `.ndjson` | 逐行 JSON 高亮与校验、单行嵌套 JSON 展开查看 |
| **XML** | `.xml` | 标签高亮、结构校验与格式化 |
| **SQL** | `.sql` | 语法高亮与脚本编辑 |
| **纯文本** | `.txt` | 轻量纯文本记事与查找替换 |

---

## 核心特性

### Markdown 写作与阅读体验
- **三种视图无缝切换**：所见即所得（Typora 风格）、CodeMirror 6 源码编辑、左右双栏实时同步（支持拖拽调节比例与滚动联动）。
- **大文档高性能模式**：超过阈值时自动切换分块索引 + 虚拟滚动预览，支持快速大纲提取与全文检索。
- **离线 Mermaid 图表渲染**：内置本地 `mermaid.min.js`，按需懒加载渲染流程图、时序图等；自动适配深色/浅色与纸张背景主题，支持「源码 / 图表」切换、交互式拖拽平移与滚轮缩放预览弹窗（Lightbox）。
- **表格自适应列宽**：按列视觉宽度自动区分紧凑列与宽文本列，避免短列（如版本号、Commit Hash、中文状态标签）被邻列挤压成单字竖排。
- **图片与资源处理**：支持工具栏选图、拖拽与剪贴板图片粘贴，以及相对路径本地图片预览。

### 结构化文本与 Office 保留
- **嵌套 JSON 下钻（`⌥Enter`）**：在 JSON / JSONL 中遇到字符串化的嵌套 JSON，可直接下钻到子标签页编辑并无损回写外层文档。
- **无损回写**：`.xlsx` 与 `.docx` 在保存时尽量保留原有文档结构、样式与权限。

### 原生 macOS 桌面体验
- **多标签页与分屏**：支持标签拖拽排序、拖入左右分屏、多窗口打开与 Finder 关联打开。
- **主题与外观定制**：支持跟随系统 / 浅色 / 深色主题、macOS 柔润与 Modern ASCII 两种界面风格、Markdown 纸张背景预设与自定义色值、系统字体选择、版心宽度滑块、窗口毛玻璃透明度与自定义背景图。
- **Dock 图标插件**：随应用打包 `DockTilePlugin.plugin`，保持个性化 Dock 图标显示。

---

## 安装使用

1. 从 [Releases](https://github.com/lixn0726/pagey/releases) 下载 `Pagey.dmg`。
2. 双击挂载 `.dmg` 后，将 `Pagey.app` 拖入 `Applications` 目录。

> **首次打开提示**：当前分发包使用本地自签名（未经过 Apple 公证）。若 macOS 提示“无法验证开发者”或拦截打开，可右键点击 `Pagey.app` 选择「打开」，或在终端执行：
> ```bash
> xattr -cr /Applications/Pagey.app
> ```

---

## 常用快捷键

### 通用与窗口
| 快捷键 | 功能 |
| :--- | :--- |
| `⌘O` / `⇧⌘O` | 打开文件 / 历史打开文件 |
| `⌘S` / `⇧⌘S` | 保存 / 另存为 |
| `⌘N` / `⇧⌘N` / `⌥⌘N` | 新建文件（选择格式） / 新建文档 / 新建 Markdown |
| `⌘T` / `⌘W` / `⇧⌘W` | 新建标签页 / 关闭标签页或窗口 / 关闭窗口 |
| `⇧⌘[` / `⇧⌘]` | 切换标签页（支持拖拽标签排序或拖入分屏） |
| `⌘F` / `⌥⌘F` | 查找 / 查找替换 |
| `⌘=` / `⌘-` / `⌘0` | 放大 / 缩小 / 重置缩放 |
| `⌥⌘R` | 在 Finder 中显示当前文件 |
| `⌘/` | 打开快捷键速查面板 |

### 编辑与视图
| 快捷键 | 功能 |
| :--- | :--- |
| `⌘Z` / `⇧⌘Z` | 撤销 / 重做 |
| `⌘B` / `⌘I` / `⌘U` / `⇧⌘X` | 加粗 / 斜体 / 下划线 / 删除线 |
| `⌘E` / `⌘K` | 行内代码 / 插入链接 |
| `⌥⌘T` / `⌥⌘I` | Markdown 插入表格 / 插入图片 |
| `⌥⌘M` / `⌥⌘P` | Markdown 切换源码模式 / 双栏对照 |
| `⇧⌥F` | 格式化文档（JSON / YAML / XML / SQL） |
| `⌥Enter` | 展开嵌套 JSON / 节点 |
| `Tab` / `⇧Tab` | 列表缩进 / 表格单元格切换 |

---

## 本地开发与构建

### 环境依赖
- **Go** 1.26+（需启用 CGO）
- **Bun**（用于安装前端依赖、运行前端测试及 esbuild 打包）
- **Xcode Command Line Tools**（macOS `clang` 用于编译 Objective-C 原生窗口桥接与 DockTile 插件）

### 从源码构建 `.app` 与 `.dmg`

```bash
# 构建当前架构 Pagey.app
./scripts/build.sh

# 构建 Universal (arm64 + x86_64) Pagey.app
./scripts/build.sh --universal

# 打包带 Applications 快捷方式的压缩镜像 Pagey.dmg
./scripts/package-dmg.sh ./Pagey.dmg
```

### 命令行启动选项

```bash
# 直接打开文件（或无参数打开欢迎页）
./Pagey.app/Contents/MacOS/pagey [file.md|file.xlsx|file.docx|...]

# 以新建空白文档启动
./Pagey.app/Contents/MacOS/pagey --new        # 空白表格
./Pagey.app/Contents/MacOS/pagey --new-docx   # 空白 Word
./Pagey.app/Contents/MacOS/pagey --new-md     # 空白 Markdown

# 作为临时导入打开（保存时要求另存为）
./Pagey.app/Contents/MacOS/pagey --import path/to/file.xlsx

# 无窗口 HTTP 服务模式（便于前端联调）
./Pagey.app/Contents/MacOS/pagey --serve :8080 [file]
```

### 运行测试与类型检查

```bash
# 前端单元测试与 TypeScript 类型检查
cd web && bun test && bunx tsc --noEmit

# Go 后端测试
go test ./...
```

---

## 仓库结构

```text
.
├── main.go                  # 应用入口、WKWebView 窗口与菜单/文件队列绑定
├── dialog_darwin.{go,m}     # macOS 原生文件对话框、系统字体、剪贴板与窗口外观桥接
├── internal/
│   ├── office/              # 文档读写解析（xlsx / docx / csv / md / 结构化文本）
│   └── server/              # 本地环回 HTTP API、偏好设置与 Markdown 图片服务
├── macos/docktile/          # Dock 图标持久化插件
├── scripts/                 # build.sh（前后端构建与签名）与 package-dmg.sh
├── docs/contract.md         # 前后端数据模型与接口契约
└── web/                     # TypeScript 前端源码（Markdown/表格/文本编辑器、样式与单测）
```
