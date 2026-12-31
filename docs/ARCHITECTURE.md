# StudyOne · 系统架构

> 更新：2026-12-31｜维护：史官｜审核：总控工程师
> **本文件是模块职责与数据流的唯一权威来源。** 状态进展见 [PROJECT_STATUS.md](PROJECT_STATUS.md)。

---

## 一、技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 后端 | Python 标准库 `ThreadingHTTPServer` | **无 Flask / FastAPI / Django**。刻意选择，减少部署依赖 |
| 前端 | 原生 HTML + CSS + JavaScript | **无 React / Vue / Tailwind**。所有状态管理手写 |
| PDF | PyMuPDF、pdf.js、Pillow | PyMuPDF 后端解析，pdf.js 前端渲染 |
| 公式 | KaTeX | 讨论区与讲解渲染 |
| 存储 | 本地文件（JSON） | **无数据库**。原子写入 + 锁 |
| 测试 | `unittest`（Python）+ 原生 Node 脚本（前端） | 无 pytest 依赖 |

固定依赖见 `requirements.txt`。

---

## 二、目录结构

```
StudyOne/
├── AGENTS.md                    # Agent 工作规范
├── README.md                    # 用户向说明（唯一被 git 跟踪的根目录 md）
├── private-courses/             # 私人课程和学习记录，禁止入库
├── assets/                      # 风格预览与吉祥物素材
├── docs/                        # 项目文档（见第七节）
├── server.py                    # HTTP 入口与全部路由
├── web/                         # 前端（原生）
│   ├── index.html               # 首页
│   ├── reader.html              # 文献/书籍阅读器
│   ├── code.html                # 课程/代码空间
│   └── *.js / *.css             # 见第三节
├── tools/                       # 测试脚本与运维工具
├── browser-demo/                # 离线演示（预生成内容，不能证明真实链路）
├── requirements.txt
└── [后端业务模块]                # 见第三节
```

### 数据目录（**严禁读取/修改/暴露**）

| 目录 | 内容 | 状态 |
|---|---|---|
| `store/` | 工作区设置（含 `workspaces/settings.json`） | 🔴 敏感，禁读 |
| `data/workspaces/` | 真实用户工作区数据 | 🔴 敏感，禁读 |
| `papers/` | 论文语料 | 🔴 敏感，禁读 |
| `.env` | 密钥 | 🔴 敏感，禁读 |

`.gitignore` 已排除这些路径。

---

## 三、后端模块职责

### 3.1 入口与任务

| 文件 | 职责 |
|---|---|
| `server.py` | PG 入口。ThreadingHTTPServer + Handler，全部路由定义、本机守卫 `local_study()`、`continue_learning()` 聚合 |
| `workspace_tasks.py` | 任务池 `TaskPool`。构造时读取历史（`recover=False` 时只读不改写）、活跃任务索引 |
| `workspace_store.py` | 工作区记录管理与边界校验 |
| `store.py` | 底层存储。P0 防静默覆盖 + `RLock` 原子合并 |
| `review_queue.py` | 复习/续办队列。文献、书籍复习队列 + 代码空间续办队列 |
| `health_diagnostics.py` | 本地数据健康中心。只读诊断，汇总异常、可续办、失败计数 |

### 3.2 阅读与模型

| 文件 | 职责 |
|---|---|
| `m1_parse.py` | PDF 解析主流程 |
| `figure.py` | 图表识别（双栏中缝约束、页眉过滤） |
| `figure_catalogue.py` | 图表目录索引 |
| `figure_isolation.py` | 图表数据隔离 |
| `table_reader.py` | 表格读取（跨页表格） |
| `ocr_layout.py` | OCR 版面分析 |
| `llm.py` | 模型调用。`ModelResultUnknown` 时不重发 |
| `discussion.py` | 流式讨论。拒绝 error 流，不保存半截文本 |
| `notebook_records.py` | 笔记记录 |
| `paper_compare.py` | 跨篇对照 |
| `paragraph_explain.py` | 段落分层讲解（SSE 流式） |

### 3.3 课程与媒体

| 文件 | 职责 |
|---|---|
| `course_tracks.py` | 课程轨道管理 |
| `course_ingest.py` | 导入、队列、恢复。**恢复兼容性关键逻辑见 5.2** |
| `course_asr_worker.py` | 本地录像 ASR |
| `course_capture_worker.py` | 关键帧截取（父进程受控只读句柄交 PyAV） |
| `gpu_lease.py` | GPU 租约状态机 + Windows Job Object 进程树回收 |
| `youtube_ingest.py` | YouTube 导入（严格 URL/SSRF 校验） |
| `tencent_meeting_ingest.py` | 腾讯会议云录屏导入（隔离浏览器、零凭据） |
| `asr_service.py` / `asr_worker.py` | ASR 服务 |

### 3.4 学习与扩展

| 文件 | 职责 |
|---|---|
| `study.py` | 学习流程入口 |
| `study_mcp.py` | MCP 相关入口 |
| `version_learning.py` | ⚠️ **已于 2026-12-25 回退删除** |

---

## 四、前端模块职责

| 文件 | 页面 | 职责 |
|---|---|---|
| `studyone-home.js` + `studyone-home.css` | 首页 | 首页渲染、继续学习条 |
| `studyone-workspace.js` | 通用 | 工作区切换与通用状态 |
| `reader.html` | 阅读器 | 文献/书籍阅读页骨架 |
| `book-mode.js` | 阅读器 | 书籍章节模式 |
| `reading-notebook.js` | 阅读器 | 笔记栏、搜索、收藏状态持久化 |
| `reading-review.js` | 阅读器 | 复习抽屉 |
| `reader-discussion.js` | 阅读器 | 讨论区、Markdown + KaTeX 渲染 |
| `paper-compare.js` | 阅读器 | 跨篇对照 |
| `code.html` | 课程页 | 课程/代码空间骨架 |
| `studyone-code.js` | 课程页 | 版本路线、Tutor 导航、`isCurrent` 守卫 |
| `studyone-course-ingest.js` | 课程页 | 课程导入面板、腾讯会议、YouTube |
| `studyone-player.js` | 课程页 | 播放器、YouTube 播放器、断点 |
| `studyone-media-stage.js` | 课程页 | 媒体舞台 |
| `studyone-skill-tree.js` | 课程页 | 技能树 |
| `reading-theme.css` | 全局 | 七套主题与亮暗色（本轮未改动） |
| `tokens.css` | 全局 | 设计变量 |
| `buttons.css` / `studyone-shell.css` / `studyone-code.css` / `reading-editor.css` / `settings-center.css` | 全局 | 分区样式 |

---

## 五、关键机制

### 5.1 工作区隔离

三个空间（文献 / 书籍 / 课程代码）在数据、任务、异步请求三个层面隔离：

1. **数据层**：每空间独立目录，`workspace_store.py` 校验边界，禁止跨空间路径访问。
2. **任务层**：`workspace_tasks.py` 的 `TaskPool` 按身份隔离，坏任务隔离不阻塞队列。
3. **前端层**：切课/切文档/销毁播放器时清理旧资源并**忽略过期响应**，防止错误跳转与跨课显示。

### 5.2 课程恢复兼容性（R4 核心）

`course_ingest.py` 的启动恢复流程：

```
CourseIngestManager.__init__
  └→ 遍历 tracks/*/lectures/*/manifest.json
      └→ _lecture_manifest(path, recovery=True)
          ├─ 合法 active 记录 → atomic_json 改写为 "interrupted"
          └─ 残缺 active 记录（缺 inputs.mode 或 checkpoint_key）
              → raise ValueError("Incomplete active lecture manifest")
              → 被 except (OSError, ValueError, RecursionError) 捕获
              → 记录 diagnostic，**跳过不改写**
```

**这是刻意设计**：残缺记录原字节不变，避免把半合法记录"修复"成更难排查的状态。

**历史事故**：`tools/test_studyone_phase2a.py:417` 曾只写 `{"status": "running"}`，导致该断言永远失败。根因是**测试夹具不完整**（未按正式清单写入 `inputs` 和 `checkpoint_key`），不是业务逻辑退化。2026-12-30 经总控核对 `777d270`、`4faaa78`、`fb94de2` 三次历史提交确认，修复方式是补齐夹具，业务恢复逻辑未改。

**约束**：不得为通过测试放宽 `_lecture_manifest` 的整体校验。

### 5.3 模型调用重试边界

- `llm.py` 遇到 `ModelResultUnknown`（POST 已发出但结果未知，可能已被计费）时，**阻止上层重发**，向调用者抛出不确定状态。
- `discussion.py` 流式回答出现顶层 `error` 或意外截断时，**不保存半截文本**，即便随后收到 `[DONE]`。
- 设计目标：宁可让用户重试，也不产生静默重复计费或半损坏数据。

### 5.4 本机访问守卫

`local_study()`（`server.py:720-730`）要求同时满足：

1. 绑定 `127.0.0.1`
2. `Host` 同源
3. `Origin` 同源
4. `Sec-Fetch-Site` 同源

不满足则返回 403。所有本机管理接口（摘要、诊断、课程、腾讯会议）必须维持此守卫。

### 5.5 健康诊断只读性

`health_diagnostics.py` 设计要求：

- **显式触发**，不向首页增加隐式扫描
- **只读**，不恢复、不改写任何记录
- 只返回合规标识、固定错误码和计数，降低隐私暴露

显式诊断重读磁盘历史并合并活跃任务。无法恢复的残缺讲次只报告错误，保留原件。

---

## 六、接口关系

| 端点 | 方法 | 用途 | 本机守卫 |
|---|---|---|---|
| `/api/workspaces/summary` | GET | 首页聚合（含 `continue_learning`） | ✅ |
| `/api/workspaces/health-diagnostics` | GET | 健康诊断 | ✅ |
| `/api/workspaces/{literature\|books}/review-queue` | GET | 文献/书籍复习队列 | ✅ |
| `/api/workspaces/code/resume-queue` | GET | 课程续办队列 | ✅ |
| `/api/explain` | POST | 段落分层讲解（SSE 流式） | — |
| `/tencent-meeting/import` | POST | 腾讯会议导入 | ✅ |
| `/tencent-meeting/status` | GET | 腾讯会议状态 | ✅ |
| `/tencent-meeting/<action>` | POST | 腾讯会议操作（含 `close`） | ✅ |

完整路由列表以 `server.py` 为准。

---

## 七、文档目录职责

| 路径 | 内容 | 维护 |
|---|---|---|
| `docs/PROJECT_STATUS.md` | 状态、验收、阻塞、风险 | 史官 |
| `docs/ARCHITECTURE.md` | 本文件：模块、数据流、隔离 | 史官 |
| `docs/DECISIONS.md` | 决策与原因 | 史官 |
| `docs/CHANGELOG.md` | 变更历史 | 史官 |
| `docs/TASKS.md` | TBD/OPEN 任务清单 | 史官 |
| `docs/AGENT_HANDOVER.md` | 交接导航 | 史官 |
新功能及维护记录按 [决策 D-011](DECISIONS.md) 分配到上述六份文档。

---

## 八、边界与限制

| 限制 | 说明 |
|---|---|
| `browser-demo/` 不能证明功能正常 | 使用预生成内容，不触碰真实导入/推理/写入 |
| 服务为单机本地 | 无多用户、无鉴权体系，依赖 `local_study()` 本机限制 |
| 无数据库事务 | 依赖文件原子写入，断电耐久性与高并发未完全保证 |
| 测试无 pytest | 直接 `python tools/test_xxx.py` |
| 前端测试需浏览器 | 部分测试需 spawn Edge，受限沙箱会 EPERM |

## 使用指南

运行 `python server.py`，访问 http://127.0.0.1:8765/ 。保留 PaperPrism 的文件夹名、存储键和环境变量，旧书库无需迁移。

### 选择正文模型

在 StudyOne 菜单打开设置。使用 Codex 前先运行 `codex login` 并用 ChatGPT 登录。文本和视觉通道都可以选择 ChatGPT · Codex App Server、CLI 或兼容 API。保存后可分别测试连接，测试会消耗所选模型的额度。切换模型后刷新已打开的学习页。

- App Server 为每次提交建立临时线程。Tutor 支持流式显示，会重发最近五轮和本次提问。重启浏览器后，使用同一浏览器配置和同一地址恢复练习。
- CLI 需要支持 `--ignore-user-config` 的版本。两种方式都使用临时工作目录和只读沙箱。订阅失败时直接报告错误。图表和公式使用设置中心选定的视觉通道。
- 本地运行指书库和应用部署在电脑上。使用云模型时，相关材料会发往云端。App Server 会读取本机 Codex 配置，只读沙箱不能阻止所有读取或已配置的外部工具。请使用可信配置和可分享材料。

### 学习工作流

打开「Tutor 学习」。D1 从原课的待答题开始，可以展开实时源码，对照浏览器请求和后端保存函数，再提交自己的解释。导师根据当前断点反馈并追问。草稿和对话保存在浏览器 localStorage，清理站点数据会丢失。课程原件、独立验证评级和 Codex 对话不会随网页练习改变。

课程索引扫描 `private-courses/tutor/modules/*/*.md`，可按原模板加入其他主题。当前源码关联仅覆盖 D1。

### 可选 MCP 服务

在具备项目依赖的 Python 环境内运行以下命令。注册操作会修改自己的 Codex 配置，按需使用。

```powershell
python -m pip install -r requirements-mcp.txt
codex mcp add studyprism -- (Get-Command python).Source (Resolve-Path .\study_mcp.py).Path
```

仅连接可信客户端。服务通过 stdio 提供 list_papers、paper_summary 和 tutor_courses。客户端可以读取论文文件名、已保存的概览和教学断点，不提供写入和删除工具。取消注册使用 `codex mcp remove studyprism`。

## 阅读器验证范围

阅读器按物理页索引图注，包含参考文献后的图和附录。表格回退识别覆盖部分对齐表、换行列名、回归模型及稀疏单元格。无法确认的空格保留为空，需对照原页核实。

12 月 17 日的历史抽样覆盖 46 篇、1,311 页。以交叠面积超过较小区域的 12% 计，重叠图表对从 31 降至 0。该指标无法证明图表完整、图注无遗漏，也不能推及扫描件、合并表头或任意跨页表格。
