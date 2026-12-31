# StudyOne · 变更历史

> 更新：2026-12-31｜维护：史官｜审核：总控工程师
> **本文件按时间记录发生了什么。** 状态查询见 [PROJECT_STATUS.md](PROJECT_STATUS.md)，任务清单见 [TASKS.md](TASKS.md)。
## 2026-12-31 · 伴读与离线演示

- 伴读入口改为 `reading-companion.js`，保留三种形象。读取当前及收藏布局时兼容历史隐藏设置。知乎拓展阅读继续使用 `zhihu.py`。
- 清除正式阅读器和两套离线产物中的废弃形象与书签图片，使用公开样本重建。独立复验覆盖布局恢复、伴读拖拽、侧栏折叠、知乎设置及主题展示。检索触发条件另见 [任务清单](TASKS.md) OPEN-12。

- 风格预览的新增书签改用内联 SVG，撤下四张旧截图，保留四个入口。代码工程师报告书签夹具通过。总控复核入口、桌面与 390px 预览首页，以及更新后的 117 个静态资源引用。

## 2026-12-31 · 文档与资源分离

- 项目文档限定为六份。合并使用指南和阅读器验证范围，清除旧计划、阶段报告与归档。维护分工见 [决策 D-011](DECISIONS.md)。
- 私人课程移入 `private-courses/`，同步课程读取、目录保护和 Git、Docker 排除规则。风格预览及吉祥物素材移至 `assets/`，同步构建、校验和 CI 路径。
- 隔离夹具验证 D1 断点与原件只读、课程目录保护。静态资源检查覆盖 125 个引用及两套演示包的样本 PDF。

## 2026-12-30 · 文档体系重构

建立六份主文档，迁入既有变更记录，保留原任务编号。

### 12 月 30 日视觉复审

前端实现师交付 126 张隔离截图。设计师抽查 6 张，初审有条件通过。总控补看 2 张，并安排 3 项 P1、4 项 P2 修复。后续进度见 [任务清单](TASKS.md)。

### 前端验收落账

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-30 | 【验收】**前端五项功能修复（#72）与七项视觉修复（V1–V7）正式通过本轮验收**。视觉二次验收由前端设计师抽查修复后 8/76 张关键截图 + 自动检查 0/76 溢出；功能修复由总控独立复核 `web/studyone-home.js`、`web/reading-review.js` 源码及对应聚焦测试用例 | 已验收 |
| 12-30 | 【登记】**前端设计师提出 3 条 P2 视觉小问题**：①文献抽屉 460px 状态徽章换行占 3 行 ②书籍与文献抽屉主张换行布局不一致 ③课程侧栏 `9em` 展开区截断无渐隐/滚动提示。**不阻塞 R1–R5 收口**，登记至 [TASKS.md](TASKS.md) 第六节待下一轮评估 | 已完成 |
| 12-30 | 【边界】验收未覆盖真实 PDF 阅读器 460px 面板、完整课程三栏、其余 5 个阅读器 tab 及真实后端联调；6/6 聚焦前端测试为**成员自报，本轮未重跑**；证据目录 存本地临时目录，未纳入版本库 | — |

---

## 2026-12-30 · R1–R5 全部闭环（06:10 定时接续后收口）

> 06:10 定时唤醒后，总控开启本地代理并启动最后两路零文件重叠后端并行收口。**至此 R1–R5 全部开发与代码审查项均已验收闭环。**

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-30 | 【复核】**全知之眼 R4 后端最终独立只读复核：有条件通过**。原 3×P1 + 1×P2 全部闭环——`llm.py:892-900,997-1000,1316-1319` 三入口及嵌套重试优先传播 `ModelResultUnknown`；`discussion.py:200-224,306-319` 错误事件立即终止；`course_ingest.py:592-603,795-811` 读取异常降级为空状态保留损坏原件；`course_ingest.py:545-561,582-588` 校验目录身份、模式与检查点 | 已验收 |
| 12-30 | 【复核】**夹具兼容性通过**：核对历史提交 `777d270` 的 `course_ingest.py`，原始写入逻辑确实包含 `inputs.mode` 与 `checkpoint_key`；`tools/test_studyone_phase2a.py:417-423` 夹具补齐合理，`tools/test_round4_resilience.py:67-106` 同时覆盖合法旧记录恢复与损坏原件保留，**未发现借改夹具掩盖兼容性退化** | 已验收 |
| 12-30 | 【审查】**全知之眼新增 1×P1**：`llm.py:526-528` 的 `exc.read()` 位于 `except HTTPError` 内，读取错误响应体时遇 `TimeoutError`/`IncompleteRead` 不进同级后续异常处理，仍可能被三业务入口宽泛异常重试捕获 | 已完成审查 |
| 12-30 | 【修复】**总控直接小修新增 P1**：`llm.py:526-531` 保护错误响应体读取，将 `OSError`/`http.client.HTTPException` 转为 `ModelResultUnknown`；新增 `test_http_error_body_read_failure_raises_unknown_and_blocks_business_retry`（`tools/test_round4_resilience.py:401-435`）覆盖 `TimeoutError`/`IncompleteRead` 及 `_map_notes`/`jump1`/`annotate_batch` 三入口只发送一次且不泄露敏感信息 | **已验收（总控亲跑 `python -m unittest tools/test_round4_resilience.py -v` 19/19 通过，0.992s）** |
| 12-30 | 【实现】**代码工程师完成 R3/R5 三项诊断修复**：P1-1 先复现缓存过期，显式诊断改重读只读历史并合并活跃池实时状态、已删旧历史不复活、首页仍复用缓存；P1-2 残缺活跃清单报固定错误码 `manifest_unreadable` 且保留原字节、未改未放宽 `_lecture_manifest`；P2-5 补齐坏流水线状态与坏文档清单两场景前后快照比对 | 成员报告 29/29 |
| 12-30 | 【验收】**总控终审 R3/R5 通过**：核对 `server.py:69-90`、`health_diagnostics.py:92-104` 及 `tools/test_health_diagnostics.py`；**亲跑 `python -m unittest tools/test_health_diagnostics.py tools/test_continue_learning.py -v` 29/29 通过**（1.106s） | 已验收 |
| 12-30 | 【收口】**R1–R5 全部开发与代码审查项验收闭环** | 已完成 |

---

## 2026-12-30 · R1–R5 补录与审查收口

### 补录（按总控派单事后补录，非实时）

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-28～12-30 | 【实现】**R1-Batch1 后端**：`store.py` P0 防静默覆盖 + `RLock` 原子合并；`server.py` 任务 `doc` 定位与活跃任务索引 | 已验收（Pass） |
| 12-28～12-30 | 【实现】**R2 后端队列**：新增 `review_queue.py`，提供 `/api/workspaces/{literature\|books}/review-queue` 与 `/api/workspaces/code/resume-queue` | 已验收（31/31，成员报告 + 文件存在性已核实） |
| 12-28～12-30 | 【审查】**R2 前端审查**：检出 3×P1 + 2×P2（`book-mode.js`、`reader.html`、`studyone-code.js`） | 待复审（已于 12-30 经全知之眼确认修复） |
| 12-28～12-30 | 【实现】**R3 后端收口**：`server.py` 统一 `recent` 与 `continue_learning` 的标识、脱敏、时间与异常值处理 | 成员报告通过（56/56 自报） |
| 12-28～12-30 | 【实现】**R5 健康诊断**：新建 `health_diagnostics.py`，挂载 `GET /api/workspaces/health-diagnostics` | 待复审 → 12-30 审出 2×P1 修复中 |
| 12-28～12-30 | 【验证】**R3/R5 测试**：`tools/test_continue_learning.py`、`tools/test_health_diagnostics.py` 及相关回归合计 56/56 | 成员报告通过（未独立复跑） |
| 12-28～12-30 | 【实现】**R4 后端**：`llm.py` 阻止 `ModelResultUnknown` 重发；`discussion.py` 拒绝 error 流；`course_ingest.py` 容错读取与恢复清单校验 | 待复审（17/17 自报，既有回归 7/8） |
| 12-28～12-30 | 【审查】**R4 全知之眼 #43**：提出 3×P1 + 1×P2 | 待复审 |
| 12-28～12-30 | 【实现】**R3 前端**：`studyone-course-ingest.js`、`studyone-player.js`、`reading-notebook.js`、`reader-discussion.js`、`paper-compare.js` 涉及跨课隔离、录像清空、来源校验、播放器解绑、筛选去重、旧响应隔离 | 成员报告通过（15/15 自报） |
| 12-28～12-30 | 【实现】**R2/R4 前端**：补报处理 `book-mode.js`、`reader.html`、`studyone-code.js` 的 3×P1 + 2×P2，接入首页续学条、阅读器复习抽屉、课程续办抽屉（新增 `web/reading-review.js`、`web/tokens.css`） | 待复审（视觉验收未做） |

### 审查与修复

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-30 | 【审查】**独立复审成员 R3/R5 独立复审**：提出 2×P1（诊断缓存长期不刷新、残缺 running 讲次显示健康）+ P2-5（测试缺只读完整性断言）+ P3 建议 | 已完成审查，修复已派 |
| 12-30 | 【核查】**总控核查 P1-1 技术判断并纠正**：`recover=False` 初始化时**实际会扫描历史**（`workspace_tasks.py:90`、`192-205`），问题不在首次不读取，而在 `_SUMMARY_POOLS` 实例被永久复用、内存 `tasks` 映射首次构造后不再与磁盘同步 | 已完成 |
| 12-30 | 【修复】**R4 回归失败修复**：核对 `777d270`、`4faaa78`、`fb94de2` 三次历史提交，确认正式清单一直包含 `inputs` 和 `checkpoint_key`；定性为夹具不完整。改 `tools/test_studyone_phase2a.py`（补夹具）+ `tools/test_round4_resilience.py`（补测 `queued`/`running`/`cancelling` 可恢复为 `interrupted`，断言损坏及不完整清单原字节不变）。**未改业务代码** | 成员报告通过（26/26 自报） |
| 12-30 | 【审查】**全知之眼前端 R2–R4 复核**：确认 R2 五项原始问题均有针对性修复，R3 主要隔离机制已落实；另提 2×P1 + 3×P2 新增问题（见 [PROJECT_STATUS.md](PROJECT_STATUS.md) 4.2） | 已完成审查，修复已派 |
| 12-30 | 【审核】**总控验收 R1–R5 历史补录**，修正部分历史表述并补录最新两份独立审查结论 | 已验收 |

### 迁移

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-30 | 【迁移】**底层执行引擎迁移至 Pi**。交接入口统一为 [接手指南](AGENT_HANDOVER.md) | 已完成 |
| 12-30 | 【流程】**暂停 → 上下文恢复 → 恢复推进**。用户要求先恢复上下文不开发；独立复审成员 与史官分别汇报理解/职责/缺失信息；总控确认分工后用户授权「按剩余任务内容进行分配」 | 已完成 |

---

## 2026-12-27 · TBD-1~9 落地、体验审查 22 项、OPEN 收口

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-27 | 【实现】**TBD-1**：`figure.py` 引入双栏中缝约束与页眉过滤，修复 `parsed={}` 时读 `parsed['paras']` 的 KeyError 两处；真实 `World Models.pdf` 第 3 页 Figure 5 / Figure 7 独立成框且不包页眉 | 已完成（待用户重启实测） |
| 12-27 | 【实现】**TBD-2/3/8**：讨论区区分概念查询与论文证据核查、放宽追问；回复接入安全 Markdown + KaTeX；标题首轮自动总结 + 设置中心「间隔 3–4 轮重新总结」极简开关 | 已完成（待用户重启实测） |
| 12-27 | 【实现】**TBD-4**：改用 `pdf.js` 原生 `getAnnotations()` 保留原 PDF 链接层，外部 `http/https` 安全新标签打开，内部目录/图表/参考文献跳页，无链接处不补链 | 已完成（待用户重启实测） |
| 12-27 | 【实现】**TBD-5**：打通 `/api/explain` SSE 流式通道与前端流式草稿预览、阶段提示；失败或取消时整体替换内容，不残留未核对草稿 | 已完成（待用户重启实测） |
| 12-27 | 【调研】**TBD-6**：调研报告 `tencent-meeting-course-research.md`，含网页端突破口对比、开源项目清单与元宝总结去留建议 | 已完成调研 |
| 12-27 | 【实现】**TBD-7/9**：搜索框占位精简为「搜索」；讨论按会话聚合为多层级抽屉；已收藏状态持久化并与笔记删除/撤销通过 `s1:entries-changed` 实时联动 | 已完成（待用户重启实测） |
| 12-27 | 【审查】**独立复审成员 独立终审**：Group C（#18/#19/#22）含 20+ 断言专项测试与变异测试（移除 Source 标签后测试立即报错）；删除过滤在 `visible_asks()` 生效、tombstone 保留、孤立无 `discussion_id` 的旧记录不被误删；#07 图片只取本轮显式传入；#08 上下文优先级为当前选段→本轮检索→历史补位；TBD-5 成功与失败路径均整体替换内容。**结论：可放行给用户实测提交** | 已完成（终审放行） |
| 12-27 | 【验证】产品设计师侧：Python 专项 39/39、`ruff check .` 与 `git diff --check` 零告警、前端 52/52 PASS。独立复审成员 侧：前端 51 项中 50 项 PASS，唯一失败 `test_youtube_receipt_flow.cjs` 因沙箱禁 spawn Edge（EPERM），属环境限制 | 部分完成（1 项环境受限 + 真实环境待实测） |
| 12-27 | 【缺口】独立复审成员 明确无法覆盖：**真实浏览器视觉验收与完整 Python 套件未由其跑过**；GPU 转录、在线视觉模型、YouTube 全链路需用户重启后实测 | 未完成（即 OPEN-4） |
| 12-27 | 【收口】**OPEN-1/2/3 关闭**：OPEN-1 用户已放行 GitHub `main` 分支保护；OPEN-2 `/api/workspaces/summary` 补 `local_study()` 守卫返回 403（`server.py:856-859`）；OPEN-3 保留 `epoch + track` 导航级守卫并写明契约（`web/studyone-code.js:297-301`） | 已完成 |
| 12-27 | 【验证】核心后端 13 组套件 132/132 OK、`ruff check .` 零告警、课程与 Tutor 前端 6 组回归通过、`check_demo_assets.py` 121 项静态资源通过 | 已完成 |
| 12-27 | 【提交】**OPEN-5 关闭**：`fb94de2`、`2c49072` 已推送 `origin/main`，HEAD 与远端一致，工作区 69→10 项 | 已完成（史官部分核实：GitHub CI 结果因本机网络无法访问，仅据团队汇报） |
| 12-27 | 【决策】**TBD-6 由「调研待拍板」转为「实施」**：用户提供腾讯会议分享链接方向需求后，落地后端 `tencent_meeting_ingest.py`，前端接入 | 已完成（当日待实测，提交情况见 [任务清单](TASKS.md)） |
| 12-27 | 【实现】**TBD-6 腾讯会议云录屏自动化**：隔离浏览器本人登录、扫描分享页条目、按名称筛选重命名、授权目录保存、禁止覆盖原文件，接入 `course_ingest_manager` Mode A / Mode B | 已完成（当日待实测，提交情况见 [任务清单](TASKS.md)） |
| 12-27 | 【验证】TBD-6 后端 65 项专项与回归通过（2 项条件跳过）、含一次隔离 Edge 真实 CDP 握手；Ruff 与格式检查通过；受影响 4 组前端测试通过 | 部分完成（真实下载全链路未验） |
| 12-27 | 【审查】独立复审成员 对 TBD-6 独立只读终审，**结论：安全无阻塞、放行实测**。16 组域名绕过全部拦截、`PinnedHTTPS` 防 DNS rebinding、重定向每跳复检、8 组路径测试拦截穿越/UNC/未授权目录、`O_NOFOLLOW` + `os.link` 不覆盖原文件、零凭据读写确认 | 已完成（终审放行） |
| 12-27 | 【收口】按终审意见补齐 3 处前端体验：① 新增「关闭登录窗口」按钮（调 `/tencent-meeting/close`）② 显式透出 `warning`，云字幕导出失败回退本机 GPU 转写时不静默降级 ③ 消费 `browser_available` 与 `page_title`，未装 Edge/Chrome 时禁用打开按钮并提示 | 已完成 |
| 12-27 | 【实现】**体验审查 22 项（#01–#22）整改**：误发与上下文隔离、讨论/笔记/导出/荧光、课程端三组问题 | 已完成 |

---

## 2026-12-26 · 全项目审计与 A–L 整改

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-26 | 【审计】用户指定「全知之眼」做全项目审计，以 Codex Core 为主实现方。报告 `studyone-audit-20261226.md`：1×P0、5×P1、5×P2、1×P3。P0 = 按 README 备份恢复后新版上传 PDF 原件缺失；P1 = 删除失败时笔记已删、Tutor 自动保存与切课串会话、课程视觉核对丢失模型配置、YouTube 导入成功却显示失败、断点重建复用旧配置 | 已完成（审计） |
| 12-26 | 【文档】GitHub README 与体验站修复：仓库改名后旧 Pages 链接 404、克隆地址未更新，`browser-demo-pages.yml` 只监听废弃 `master` 分支。修正链接、重写 README、工作流改为监听 `[main, master]`（`83ddffa`） | 部分完成（需用户在 GitHub 网页 Settings → Environments 添加 `main` 部署分支规则） |
| 12-26 | 【整改】**A–L 全部 12 项**（1 P0 + 5 P1 + 5 P2 + 1 P3）：备份缺件诊断、两阶段事务删除与恢复、Tutor 自动保存与切课防串会话、双通道视觉快照、YouTube 202 回执与无时间字幕语义、按依赖复用断点与不可变帧版本、自建课程续学与任务抽屉聚合、坏任务隔离与万条历史分页、健康通道与媒体预检、首页/顶栏/阅读页可点击上传与表单统一样式 | 已完成 |
| 12-27 | 【验证】整改后全量回归：后端 455 项 Python 测试全通过（含故障注入与 10,000 条任务历史性能测试），`ruff check .` 全绿；前端 49/49 PASS（含 15 组真实 Edge DOM 场景、16 组 Tutor 导航竞态）；121 项静态演示资源校验通过；`git diff --check` 零告警 | 已完成 |
| 12-27 | 【审查】独立复审成员 对 A–L 只读审查，4 轮删除/恢复故障注入（正常循环、提交点写失败、提交+回滚双失败、修复后自动 `rolled_back`）全部正确，「绝不出现原件还在但索引已丢」实测成立；`isCurrent(ctx)` 49 处调用覆盖全部异步回填点。**发现** `/api/workspaces/summary` 缺整体 `local_study` 守卫 | 已完成（问题已修） |
| 12-26 | 【工具】桌面快捷方式 `StudyOne.lnk` + 启动脚本 `tools/start_studyone.cmd`：双击即探测 `http://127.0.0.1:8765` 是否已运行（已运行则直接开浏览器，不重复启动），未运行则启动 `server.py` 并等待就绪后打开页面 | 已完成 |

---

## 2026-12-25 · Phase 2A-M1b / 2B，以及版本迭代学习的回退

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-24 | 【构想】提出「从零构建的版本迭代学习」方向，讨论稿 `studyone-versioned-project-learning-proposal.md` | 已完成（讨论稿），后于 12-25 回退 |
| 12-24 | 【设计】调研业界做法：Make a Lisp 的 11 步递进可测步骤、Full Stack Open 的连续扩展、Code Hike 的 diff/行聚焦（仅借鉴交互，不迁移技术栈） | 已完成（调研） |
| 12-24 | 【契约】确定样章基准表「四课三版」V1/V2/V3a/V3b 及细则 | 已完成（契约），后回退 |
| 12-24 | 【实现】后端样章落地：`course_samples/note_chain/{v1,v2,v3a,v3b}/`、`version_learning.py`，经 `study.py`、`server.py` 接入 | 已完成，**12-25 已回退** |
| 12-24 | 【实现】前端版本迭代界面：`web/studyone-version-stage.js`、`code.html` 挂载、`studyone-code.css`、`studyone-code.js` 联通 | 已完成，**12-25 已回退** |
| 12-24 | 【验证】`tools/test_version_learning.py` 4/4、`test_studyone_phase2a` 17/17、`ruff check` 零告警、全量前端 46/46 | 已完成（测试全绿），后回退 |
| 12-25 | 【用户体感】用户判定「是样章而非完整路径」，反馈「没有原版清晰，但说不上来」 | 已完成（复盘归因） |
| 12-25 | 【决策】**新版全部回退，仅保留原版样式**。归因四条详见 [DECISIONS.md](DECISIONS.md) D-002 | 已完成 |
| 12-25 | 【验证】回退后回归：`test_studyone_m2/m3/phase15/phase2a` 4/4 PASS；工作区干净至基线 `3e29321` | 已完成 |
| 12-25 | 【实现】**Phase 2A-M1b 核心**：`gpu_lease.py` GPU 租约状态机 + Windows Job Object 进程树回收、`course_asr_worker.py` 本地录像 ASR、`course_capture_worker.py` 关键帧截取 | 已完成 |
| 12-25 | 【实现】**Phase 2B**：`youtube_ingest.py` 严格 URL/SSRF 校验 + 公开字幕抓取与 CSS 解析、`/youtube/import` 与 `youtube/supplement` 路由；前端 `studyone-player.js` 新增 `createYouTubePlayer` 与到点自动暂停 | 已完成 |
| 12-25 | 【验证】Phase 2B + M1b：`test_studyone_phase2b.py` 4/4、`test_studyone_phase2a_m1b_workers.py` 7/7、`test_studyone_phase2a_m1b_integration.py` 2/2、`test_studyone_phase2a.py` 17/17；`ruff check` 全绿；外部课程目录 实测零写入。独立复审成员 只读审查提出的 2 Bug + 1 SSRF 缺口已闭环 | 已完成 |

---

## 2026-12-21～12-24 · 早期

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-21 | 【设计】课程与知识学习页（`web/code.html`）改造方案。原则：极简只做减法、纯 CSS + `--s1-*`、不用 Tailwind、紫色 `--s1-code` 仅 3 处、每区最多 1 个实心主按钮、Tutor 并入右栏 | 已完成（文档交付） |
| 12-24 | 【构想】提出「从零构建的版本迭代学习」方向，详见上文 12-24 条目 | 已完成（讨论稿） |

---

## 2026-12-25 · 原始台账建立

| 时间 | 内容 | 是否完成 |
|---|---|---|
| 12-25 | 【文档】史官首次建立 `COURSE_LOG.md`，记录「版本迭代学习」从构想、契约、落地、验收、用户体感、回退到归档的全过程 | 已完成（已于 2026-12-30 归档） |
