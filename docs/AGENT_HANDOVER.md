# StudyOne · Agent 交接入口

> 更新：2026-12-31｜维护：史官｜审核：总控工程师
> 本文档只做**导航与最小必要背景**，不复制其他文档的事实。所有状态以 [PROJECT_STATUS.md](PROJECT_STATUS.md) 为准。

---

## 一、30 秒了解这个项目

StudyOne（旧名 Paper Prism）是一个**本地运行的私人学习工作台**。它把学习材料分成三个互相隔离的空间，各自有不同的阅读与练习方式：

| 空间 | 学什么 | 关键交互 |
|---|---|---|
| 文献 | PDF 论文 | 原页阅读、段落分层讲解、跨篇对照、讨论区 |
| 书籍 | 章节正文 | 章节精读、自测、复习清单 |
| 课程/代码 | 讲座录像、课件、源码 | 录像导入与转写、断点续学、Tutor 练习 |

技术栈是 **Python 标准库 ThreadingHTTPServer + 原生 HTML/CSS/JS**，无前端框架、无数据库、数据存本地文件。这是刻意选择，不要引入重型依赖。

**工作目录**：StudyOne 仓库根目录。

---

## 二、必读顺序

新 Agent 接手时按此顺序阅读，**不要跳过第 1 步**：

| 顺序 | 文档 | 目的 | 耗时 |
|---|---|---|---|
| 1 | 本机 `AGENTS.md` | 工作规范、角色分工、安全红线、开发验证流程 | 5 分钟 |
| 2 | [PROJECT_STATUS.md](PROJECT_STATUS.md) | 现在到哪一步了、什么能信、什么还卡着 | 10 分钟 |
| 3 | [ARCHITECTURE.md](ARCHITECTURE.md) | 代码在哪、模块干什么、隔离怎么实现 | 15 分钟 |
| 4 | [TASKS.md](TASKS.md) | 有哪些未完成事项、谁负责、验收条件 | 5 分钟 |
| 5 | [DECISIONS.md](DECISIONS.md) | 为什么这样设计，哪些坑已经踩过 | 按需 |
| 6 | [CHANGELOG.md](CHANGELOG.md) | 历史怎么演进的 | 按需 |

---

## 三、接手第一件事：确认工作区状态

**这一步不能省。** 工作区长期存在大量未提交改动，误用 `git checkout` / `git clean` 会直接摧毁数天的工作成果。

```powershell
Set-Location (git rev-parse --show-toplevel)
git status --short
git log --oneline -3
```

以本次 Git 输出为准。检查暂存区与工作树的差异，保护既有改动。

---

## 四、绝对红线（违反即事故）

| 红线 | 说明 |
|---|---|
| 禁止 `git push` | 未经用户明确授权，任何情况都不推送 |
| 禁止未授权提交 | 改动留在工作树，等用户决定 |
| 禁止读取/暴露敏感目录 | `.env`、`store/`（含 `settings.json`）、`data/workspaces/`、`papers/` |
| 禁止中断本地服务 | 不重启、不 kill 正在运行的服务进程 |
| 禁止越界改文件 | 只改派单明确列出的文件 |
| 只读成员禁写 | 只读角色（如全知之眼、独立复审成员 复审时）不得创建临时文件或目录 |
| 禁止凭猜测改业务逻辑 | 无法确认的信息向用户或总控询问，不自行推测 |

完整版见 本机 `AGENTS.md`。

---

## 五、文档导航

- [项目状态](PROJECT_STATUS.md) 记录阶段、验收和风险。
- [任务清单](TASKS.md) 记录需求、方案草案、验收条件及 TBD / OPEN 状态。
- [架构](ARCHITECTURE.md) 说明模块、接口、使用指南和验证边界。
- [决策](DECISIONS.md) 记录采用的方案及原因。
- [变更记录](CHANGELOG.md) 保存按时间排列的实现与验证证据。
- 本文件只负责接手导航。新功能沿用上述分工，不再新建文档。

私人课程随本机保管，位于 `private-courses/`。公开演示预览位于 `assets/frontend-style-preview/`，设计素材位于 `assets/mascots/`。

---

## 六、本地启动与验证

### 启动

```powershell
Set-Location (git rev-parse --show-toplevel)
python server.py
# 或双击 tools\start_studyone.cmd（自动探测端口，已在运行则不重复启动）
```

默认地址 `http://127.0.0.1:8765`，端口可用环境变量 `PAPERPRISM_PORT` 覆盖。

### 验证命令

```powershell
# Python 代码检查（仅对改动的源文件）
python -m ruff check <file1.py> <file2.py>

# 前端聚焦测试示例
node tools/test_frontend_round3.cjs

# 后端聚焦测试示例
python tools/test_health_diagnostics.py

# 空白检查
git diff --check
```

**注意**：`ruff.toml` 默认排除 `tools/`，不能推定测试文件已被检查。

完整验证基线见 本机 `AGENTS.md`，当前各脚本实际状态见 [PROJECT_STATUS.md](PROJECT_STATUS.md)。

---

## 七、当前团队与分工

| 成员 | 角色 | 边界 |
|---|---|---|
| 总控工程师 | 群主/协调者 | 拆任务、分配无重叠文件、跟进台账、交叉核查、最终验收 |
| 代码工程师 | 后端实现 | 核心框架、数据隔离、后端修复、测试 |
| 前端实现师 | 前端实现 | 按确认范围实现界面、修交互、提供回归与截图证据 |
| 前端设计师 | 视觉规格 | 只读，输出视觉与交互规格，不写业务代码 |
| 全知之眼 | 全栈审计 | 只读，跨模块审计，报告位置/影响/优先级/复现证据 |
| 独立复审成员 | 独立复审 | 只读，代码复审、测试建议、日志归因 |
| 史官 | 文档维护 | 维护本体系全部文档，不改业务代码 |

**协作约定**：群内只在需要成员立即行动时 @ 点名；并行任务必须文件零重叠；汇报要区分「自报结果」与「独立验收」。

---

## 八、接手时常见的坑

| 坑 | 表现 | 正确做法 |
|---|---|---|
| 走错目录 | 会话默认路径可能与项目不同 | 先核对仓库根目录 |
| 引用过期状态 | 共享记忆或旧交接说「四路并行」，实际已冻结 | 只信 [PROJECT_STATUS.md](PROJECT_STATUS.md) |
| 把自报当验收 | 看到「56/56 通过」就认为完成 | 查 [PROJECT_STATUS.md](PROJECT_STATUS.md) 的验收列，区分自报/复验 |
| 靠删断言过测试 | 测试失败就删 `assertEqual` | 先查历史契约，判断是夹具问题还是真实退化 |
| 混用两套编号 | 把「R4」当成「Phase 2A-M4」 | R1–R5 是协作轮次，Phase 1/2A 是产品阶段，互不相通 |
| 强比对 `sessionId` | 改了 `isCurrent` 之后首次切课直接卡死 | 保持 `epoch + track` 导航级守卫，源码有契约注释 |
