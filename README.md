# VP 跟榜模拟器 (VP Scoreboard Simulator)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-green.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/Tests-70%20passing-brightgreen.svg)](#单元测试)
[![DOMjudge UI](https://img.shields.io/badge/UI-DOMjudge%209%20Style-blueviolet.svg)](#界面与交互)
[![Zero Dependency](https://img.shields.io/badge/Dependencies-0%20(Pure%20Node.js)-orange.svg)](#技术架构)

> **专为 ICPC / CCPC 区域赛 Virtual Participation (VP) 训练打造的高拟真本地跟榜与评测模拟环境。**
> 
> 导入 Rankland 导出的 `.srk.json` 榜单后，程序按真实比赛时间轴高保真回放全场提交与排名，并将你的 VP 队伍无缝插入榜单。支持直交代码到 QOJ / Codeforces、后台自动轮询提交状态、最后一小时真实封榜、以及 **2026 CCPC 新赛制（动态盲题号与四级题目排序）**。

![界面预览](preview.png)

---

## 🌟 核心特性

- 🎯 **DOMjudge 9 原生级高保真视觉**
  完整复刻 DOMjudge 9 公开排行榜：固定顶栏、进度条、赛事卡片、`rank / team / score / 题目列` 表格、Summary 汇总行、Cell colours 图例与 Last Update 页脚，投屏训练时与真实赛场观感完全一致。
- ⚡ **零第三方依赖 (Zero-Dependency)**
  纯原生 Node.js 服务 + 原生 HTML/CSS/JS，无需 `npm install` 任何第三方包，下载即跑；无联网 CDN 强依赖，局域网与离线断网环境均可稳定运行。
- ⏱️ **以服务端为唯一权威的抗休眠时钟**
  无论浏览器标签页切后台、被系统降频节流，还是电脑睡眠唤醒，回到前台均自动高精度平滑对时，彻底解决传统前端计时器“越挂越慢”的痛点。
- 🏆 **全赛制支持：经典 ICPC / XCPC 与 2026 CCPC 新榜单模式**
  - **经典 XCPC 模式**：标准罚时计算、一血高亮、最后一小时对手封榜（本队保持实时，或可选全榜严格封榜）、赛后终榜揭榜。
  - **2026 CCPC 新榜单模式**：严格实现官方新规则，封榜前隐藏未解题号（表头显示 `?`）、各队独立四级题目排序，当全场 AC 队伍达到阈值（官方基准 `min(50, ⌊队数×20%⌋)`）自动揭榜；最后一小时自动恢复传统 XCPC 固定列顺序。
- 🚀 **多端直接交题（Web / Windows CLI / WSL2 Linux）**
  无需开启复杂容器或虚拟机：
  - 网页端弹窗直接拖拽代码提交；
  - Windows 原生 `submit.bat` 命令行一键提交；
  - WSL2 Linux 原生 `./submit` 命令行提交（内置 WSL Interop 与 NAT 自动穿透）；
  - 提交后自动进入 2.5s 快速轮询并实时等待评测结果回填。
- 🔄 **CF / QOJ 自动检测与离线补录双保险**
  - **Codeforces**：支持公开比赛/私有 Group/Gym 状态页自动轮询，**免 Cookie 即可运行**，自动解析作者旁 VP 计时与罚时。
  - **QOJ**：支持比赛提交流自动抓取、多账号过滤与 Nickname 识别。
  - **离线补录**：支持随时手动录入题号、状态与第几发 AC，删除记录自动拉入忽略黑名单，保障训练绝不中断。
- 🎨 **浅色 / 深色双主题**
  默认浅色（DOMjudge 原生观感），一键切换深色主题，支持 URL 参数（`?theme=dark` / `?theme=light`）便于直播或多屏展示。
- 🎖️ **实时金银铜奖牌线计算**
  按区域赛官方规则（默认 10% / 20% / 30%）自动划分奖牌段，并支持剔除非正式队伍（Star/Unofficial），奖牌线随比赛进程动态推进。

---

## 🚀 快速开始

### 运行环境
- **操作系统**：Windows 10 / 11（推荐）或 Linux / macOS
- **Node.js**：>= 20.0.0（推荐使用 LTS 版本，可在 [nodejs.org](https://nodejs.org) 下载）

### 启动方式

#### 方式 A：后台守护 + 系统托盘（推荐，适合长时间 VP）
双击运行 **`start-daemon.vbs`**（或 `start-daemon.bat`）：
- 服务在后台静默启动，并在 Windows 系统任务栏托盘常驻图标；
- 自动打开浏览器 `http://127.0.0.1:5289`；
- 双击托盘图标可快速打开排行榜，右键菜单支持查看日志或一键退出；
- 服务具备自动崩溃重启保护机制（带指数退避）。

#### 方式 B：前台窗口启动
双击运行 **`start.bat`**，或在命令行中运行：
```bash
npm start
# 或者直接：node server.js --open
```
启动后自动唤起默认浏览器打开排行榜页面。

#### 方式 C：后台隐藏启动（无托盘）
双击运行 **`start-hidden.vbs`**，服务在后台静默运行并打开浏览器。

#### 停止服务
双击运行 **`stop.bat`** 即可安全终止守护进程与服务。

---

## 📖 使用指南

### 1. 导入与切换比赛榜单
- 首次启动程序时，会自动载入根目录下自带的示例榜单（**2025 ICPC 西安区域赛公开数据**），开箱即可体验完整流程。
- 如需训练新比赛：
  1. 在 [Rankland](https://rankland.org) 或 XCPCIO 导出比赛的 `.srk.json` 榜单文件；
  2. 点击排行榜顶栏 **Jury → 导入榜单…**，选择该 `.srk.json` 即可一键载入；
  3. 导入会自动重置 VP 时钟、清空历史提交，并保留你的队伍配置。

### 2. 配置队伍信息与开始 VP
1. 点击顶栏 **Jury → 设置 → 队伍**，填写队伍名称、所属学校及队员姓名。
2. 点击顶栏 **Jury → 开始 VP**（或直接按键盘 **空格键**）。
3. 比赛时间轴开始流逝，所有历史队伍的提交按实际比赛时刻回放，排行榜动态更新。

### 3. 提交代码与出题

#### 途径一：网页端直接交题（推荐）
点击顶栏 **Submit（或按快捷键 `U`）**：
- 支持拖拽本地源码文件（如 `A.cpp`、`B.py`）到弹窗；
- 程序自动根据文件名推断题目题号与编程语言；
- 支持提交至 QOJ 或 Codeforces（首次使用需在设置中配置登录凭据或粘贴 cURL）；
- 提交后自动挂起等待评测，AC 后排行榜自动高亮并刷新。

#### 途径二：命令行一键交题
- **Windows CMD / PowerShell**：
  ```bat
  .\submit.bat A.cpp
  .\submit.bat -p B -l py sol.py
  .\submit.bat -s cf -y C.cpp
  ```
- **WSL2 Ubuntu / Linux**：
  ```bash
  ./submit A.cpp
  # 如需全局使用，可软链接到用户 PATH：
  mkdir -p ~/.local/bin && ln -sf "$(pwd)/submit" ~/.local/bin/submit
  ```

#### 途径三：自动检测轮询
在 **Jury → 提交检测（CF / QOJ）** 中配置：
- **Codeforces**：填入比赛链接（Gym / Contest / Group）与你的 Handle，**公开比赛无需 Cookie**，自动用系统 curl 抓取 status 页面换算比赛内时间。
- **QOJ**：填入比赛链接或编号、登录 Cookie（`__Host-UOJSESSID`），自动同步提交结果。

#### 途径四：离线手动补录（按快捷键 `M`）
若遇到网络故障或使用其他 OJ，可点击 **Jury → 离线补录**，选择题号、评测结果（AC / WA / TLE / MLE / RE / CE）及尝试发数，提交后立即计入实时榜单与罚时。

---

## ⌨️ 常用快捷键

| 快捷键 | 功能说明 |
| :--- | :--- |
| **空格** (`Space`) | 开始 / 暂停 / 继续 VP |
| **`U`** | 快速唤出在线交题弹窗（QOJ / Codeforces） |
| **`M`** | 快速唤出离线补录弹窗 |
| **`S`** | 快速打开设置面板 |
| **`L`** | 一键滚动定位到本队所在行 |
| **`/`** 或 **`F`** | 聚焦右上角队伍筛选输入框 |
| 进度条聚焦时 **`←` / `→`** | 回退 / 快进 1 分钟 |
| **`Shift` + `←` / `→`** | 回退 / 快进 5 分钟 |
| **`Home` / `End`** | 快速跳转至开场 / 终榜 |

---

## ⚖️ 赛制规则说明

### 经典 ICPC / XCPC 赛制
- **排名规则**：按通过题数降序排列；题数相同时，按总罚时升序排列。
- **罚时计算**：通过题目的比赛内时间（以分钟为单位向下取整）加上该题通过前每次非 CE 未通过提交罚时 20 分钟；未通过的题目不计罚时。
- **封榜机制**：最后 1 小时自动进入封榜。默认模式下**对手成绩冻结在封榜时刻，本队提交仍保持实时计算**；可在设置中开启“严格封榜（全榜冻结）”。比赛倒计时结束后全场解锁呈现终榜。

### 2026 CCPC 新榜单模式
针对 2026 年起 CCPC 推行的新赛制算法提供完整支持（官方固定参数：`revealMode: min`, `fixedCount: 50`, `percent: 20`）：
1. **封榜前盲题号**：比赛开始时所有未达标题目列隐藏题号（表头显示为 `?`）。
2. **动态揭榜阈值**：某道题目全场累计 AC 队伍数（包含本队）达到阈值 $\min(50, \lfloor N \times 20\% \rfloor)$ 时，该题全场公开题号。
3. **各队独立四级题目排序**：
   - 🥇 第 1 档：已达标公开题号的题目，按字母顺序排列在最左侧；
   - 🥈 第 2 档：本队已 AC 但全场未公开题号的题目，按本队通过时间升序排列；
   - 🥉 第 3 档：本队已尝试但尚未 AC 的题目，按本队最后一次提交时间升序排列；
   - ⚪ 第 4 档：本队尚未尝试且全场未公开题号的题目，在最右侧留空。
4. **终榜与封榜对齐**：进入最后一小时封榜时，所有题目强制公开，各队题目列统一恢复为标准的 `A..M` 传统顺序。

---

## 📂 项目结构

```text
├── server.js                   # 本地 HTTP & SSE 高性能推送服务
├── lib/
│   ├── ranklist.js             # Rankland .srk.json 格式解析与事件转换引擎
│   ├── store.js                # 会话、时钟锚点、提交与设置的落盘持久化存储
│   ├── win-proxy.js            # Windows 本地代理与网络环境探测
│   ├── tls-client.js           # TLS / HTTP 表单封装与会话维持
│   ├── detectors/              # 提交状态检测模块
│   │   ├── http.js             # curl.exe 进程级调用与 cURL 命令智能解析
│   │   ├── cf-html.js          # Codeforces status 页面无凭据解析器
│   │   ├── codeforces.js       # Codeforces 官方 API 接口适配
│   │   └── qoj.js              # QOJ 比赛提交流与详情页解析
│   └── submitters/             # 在线直接交题模块
│       ├── index.js            # 统一交题网关与平台分发
│       ├── http-form.js        # multipart 表单构造与 Cookie 合并
│       ├── qoj.js              # QOJ 网页端/赛后虚拟赛直接交题与轮询
│       └── codeforces.js       # Codeforces Gym / Contest 表单提交引擎
├── public/
│   ├── core.js                 # 核心回放、CCPC 算法、罚时与奖牌计算（前后端同构）
│   ├── app.js                  # 前端交互、SSE 监听、直接交题与渲染逻辑
│   ├── style.css               # DOMjudge 9 排行榜原生样式移植（深浅双色）
│   ├── theme-init.js           # 主题闪烁防御脚本
│   └── index.html              # DOMjudge 语义化单页 HTML
├── tests/                      # 单元测试套件（涵盖回放、CCPC 新规、直接交题、时钟等）
├── tools/                      # 辅助工具脚本
│   ├── submit.js               # 跨平台 Node.js 命令行交题脚本
│   ├── tls-fetch.py            # 特殊网络环境下的 TLS 代理辅助
│   └── vp-daemon.ps1           # Windows PowerShell 后台守护与任务栏托盘实现
├── icpc2025xi_an.srk.json      # 内置 2025 ICPC 西安站公开示例榜单
├── submit.bat                  # Windows 终端一键交题入口
├── submit                      # WSL2 Ubuntu / Linux 终端一键交题脚本
├── start.bat                   # Windows 前台启动脚本
├── start-daemon.vbs            # Windows 后台守护 + 托盘启动脚本（推荐）
├── stop.bat                    # Windows 一键停止脚本
├── preview.png                 # 项目界面预览图
├── package.json                # 项目元数据与脚本定义
└── LICENSE                     # MIT 开源许可证
```

---

## 🧪 单元测试

本项目内置了全面的自动化单元测试，覆盖了核心算法、回放逻辑、时钟防抖、CCPC 2026 规则、直接交题及各种边缘情况：

```bash
npm test
```

所有 70 项测试均应通过：
```text
✔ 示例榜单结构可解析
✔ 终榜计算与榜单原始 score 完全一致
✔ 封榜时刻的对手成绩被冻结，本队可保持实时
✔ CCPC 公开阈值三种模式与本队 VP 过题计入阈值
✔ CCPC 封榜前各队独立四级动态题目顺序（严格对齐官方 PDF 规则）
✔ 2025 ICPC 西安站真实榜单在 CCPC 模式下排名积分与经典模式严格一致
✔ QOJ 比赛题号发现、题目提交表单解析与端到端模拟交题
✔ Codeforces 提交地址归一化、编译器匹配、端到端交题与重复代码报错识别
...
ℹ tests 70, pass 70, fail 0
```

---

## 🛠️ 常见问题 (FAQ)

### Q: 启动时提示端口 5289 被占用怎么办？
先双击运行一次 `stop.bat` 杀掉已有后台进程。也可以自定义指定端口启动：
```bat
set PORT=5290
node server.js --open
```

### Q: 访问 Codeforces 需要代理怎么办？
如果你的网络访问 CF 需要 HTTP 代理，可以配置环境变量直接启动：
```bat
set HTTPS_PROXY=http://127.0.0.1:7890
node --use-env-proxy server.js --open
```

### Q: 数据保存在哪里？如何彻底重置？
所有比赛进度、队伍设置和提交记录均保存在本地 `data/` 目录中（该目录已被 `.gitignore` 排除，不会上传到代码仓库）。如需彻底清除本地所有历史数据并恢复出厂状态：
1. 运行 `stop.bat` 停止服务；
2. 直接删除 `data` 文件夹；
3. 重新启动服务即可重新生成干净环境。

---

## 📄 开源许可证

本项目基于 [MIT License](LICENSE) 开源。欢迎广大算法竞赛选手、教练及高校 ACM/ICPC 队伍自由使用、交流与改进。
