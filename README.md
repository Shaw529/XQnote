# XQnote

免登录、纯本地的 Windows 桌面待办与密码箱工具。基于 **Tauri 2 + Vue 3 + TypeScript + Vite**，当前版本 **v1.0.2**。

## 安装

安装包（v1.0，x64）：

- GitHub Releases：`https://github.com/Shaw529/XQnote/releases`
- 文件名：`XQnote_1.0.2_x64-setup.exe`

双击安装即可。启动后主窗口默认隐藏，从系统托盘图标或全局快捷键唤起；`×` 按钮是收进托盘，真正退出请用托盘菜单的「退出」。升级安装不会覆盖用户数据。

需要 Windows x64 + WebView2（系统通常已自带）。

## 主要功能

- **按天规划**：日期条宽度自适应、3–21 天无滚动条、前后切换、拖拽改期/排序、未完成日橙色提示点
- **待办详情**：标题、描述、日期、提醒时间、重复策略（每天/每周/每月）、6 种颜色标记、一层子待办
- **收集箱**：无日期想法暂存，行内连续添加，内容展开显示，点「排到」才弹日期浮层
- **独立窗口**：总览（月历缩略 + 批量操作）、AI 助手（周报对话 + AI 规划待办）、密码箱（加密文本），互不挤在主窗口内
- **浮窗气泡**：6 款可切换样式（灵动胶囊 / 活动圆环 / 桌面小组件 / 星轨 / 点阵徽章 / 像素搭子），显示今日待办/已办计数与完成进度，点击打开主面板，可拖拽，样式、透明度与置顶均即时预览；右键原生菜单支持快速添加、今日总览、打开设置、切换样式/置顶/透明度、隐藏与退出
- **AI 周报**：支持 OpenAI 兼容、Anthropic Claude、Google Gemini、Ollama 本地（含 OpenCode Go）；填完地址和 Key 自动加载模型，可多选常用模型并切换当前模型；自动携带 OpenCode Go 所需的会话头
- **AI 规划**：输入目标、开始日期、可选截止日期与每日上限，AI 按日期拆解为可执行的父子任务；确认前可编辑、删除或补子项，点击「加入待办」后一次性写入对应日期，草稿阶段不写库
- **密码箱**：PBKDF2-HMAC-SHA256（10 万次）+ AES-256-GCM，密文落盘；独立窗口、虚拟全键盘、自动保存、修改密码、清空重建
- **番茄钟 / 倒计时**：主窗口快捷入口，自定义时长与提醒
- **外观**：9 套皮肤 × 浅/深色 + 自定义本地图片背景（≤8MB），中英文切换
- **数据**：按年月 JSON 分片，支持导出 Markdown/CSV/HTML/TXT、粘贴/文件/拖拽导入（可读回四种导出格式）、更改数据目录
- **系统集成**：托盘菜单、开机自启、全局快捷键 `Ctrl+Alt+Shift+A/W/F`

> 完整操作见 [`docs/操作手册.md`](docs/操作手册.md)。

## 界面入口速览

| 位置 | 操作 |
|---|---|
| 主窗口标题栏 | AI 助手（周报 / 规划）、总览、设置、最小化、收进托盘 |
| 主窗口快捷区 | 开始专注、倒计时、今日完成统计卡（点它回到今日） |
| 底部状态栏 | 收集箱、密码箱、按时间/颜色排序切换 |
| 系统托盘 | 显示主窗口、快速添加、显示浮窗、显示总览、退出 |
| 浮窗气泡 | 左键打开主面板、按住拖动；右键：打开主面板、快速添加待办、今日总览、打开设置、悬浮窗样式、置顶显示、透明度、隐藏悬浮球、退出 |

## 数据存储

默认采用绿色目录：可执行文件同级 `data/`；若不可写则回退到系统 Tauri app data 目录。

| 文件 | 内容 |
|---|---|
| `settings.json` | 主题、皮肤、背景图、语言、AI 配置等 |
| `todos-YYYY-MM.json` / `inbox.json` | 按月的待办分片、收集箱 |
| `vault.json` | 密码箱密文（Rust 只当不透明字符串处理） |
| `exports/` | 导出的待办文件 |

浏览器预览（非 Tauri）时降级到 `localStorage`，键前缀 `xqnote:`；AI 调用在预览环境不可用。

> 密码箱采用 PBKDF2-HMAC-SHA256（10 万次）派生密钥 + AES-256-GCM 加密，主密码明文不写入任何文件。

## 开发

前置条件：Node.js、Rust（MSVC toolchain）、Windows WebView2。

```bash
cd XQnote
npm install
npm run dev          # 仅 Vite 前端预览
npm run tauri dev    # Tauri 桌面端开发
```

生产构建 / 打包：

```bash
cd XQnote
npm run build        # vue-tsc 类型检查 + Vite 生产构建
npm run tauri build  # 生成 NSIS 安装器
```

若 GitHub 下载 NSIS 工具被网络拦截，可设置镜像后重试：

```powershell
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://ghfast.top/https://github.com/tauri-apps/binary-releases/releases/download"
npm run tauri build
```

## 自动化验证

```bash
cd XQnote
npm test                         # Vitest 前端测试（137 项）
cd src-tauri && cargo test --lib # Rust 测试（30 项）
```

## 文档

- [产品介绍](docs/产品介绍.md)
- [需求设计](docs/需求设计.md)
- [架构设计](docs/架构设计-v0.1.md)
- [操作手册](docs/操作手册.md)

> 每次功能调整后，必须同步更新上述需求与架构文档，保持需求、设计、实现一致。

## 许可

项目未附带 LICENSE 文件，使用与分发请以项目所有者约定为准。
