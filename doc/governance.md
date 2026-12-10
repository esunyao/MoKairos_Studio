# 文档分层、PM ↔ Codex 协作与审计交接规范

本仓库延续 `MoKairos_Studio_React` 与 `UICRM-Embedded` 的**总-分多级递推文档体系**，并融合 **PM（Antigravity）↔ 执行者（Codex）人工中转协作流**，确保每个里程碑均可独立审计、追溯与交接。

## 1. 文档层级职责

| 层级 | 位置 | 定位 | 维护规则 |
| :--- | :--- | :--- | :--- |
| **L0 根规范** | `AGENTS.md`、`CLAUDE.md`、`README.md` | 仓库唯一规则源与门面 | `AGENTS.md` 首节「项目总体阅读说明」**逐字不动** |
| **L1 公开专题** | `doc/*.md` | 人类理解层：`README.md` 为总纲，专题拆至小写英文单数 `.md` | 随架构、依赖、契约或里程碑进展同步更新 |
| **L2 模块文档** | `lib/AGENTS.md`、`packages/*/AGENTS.md`、`rust/AGENTS.md` 及各 `doc/` | 仅做模块导航、职责边界与测试入口 | 不复制根规范，随模块落地同步建立并维护 |
| **项目约束技能** | `.agents/skills/*/SKILL.md` | 面向 PM 与 Codex 的可执行领域红线约束 | 任务书显式引用对应 Skill 名称 |
| **本地私有层** | `doc-project/`、`**/docp/`（`.gitignore` 忽略，绝不提交） | 背景、规划、Codex 任务书（`tasks/`）与审计台账（`audit/`） | AI **绝不写入** `**/docp/`；历史审计正文只读不追改 |

## 2. PM ↔ Codex 人工中转交接闭环

1. **派发阶段（PM）**：在 `doc-project/tasks/M<n>-<slug>.md` 编写原子任务书，写清目标、只读参考路径、可改文件白名单、契约、必读 Skill 与自检命令；由维护者手动转交给 Codex 执行（PM 严禁直接调用 `codex` CLI）。
2. **实现阶段（Codex）**：仅在白名单内完成编码与本地自检，如实反馈命令输出与发现的兼容问题；不建 worktree、不擅自提交 Git。
3. **验收与归档阶段（PM）**：审查 Diff 与分层红线、复跑自动化验证命令、同步更新受影响的公开 `doc/`、在 [doc-project/audit/README.md](../doc-project/audit/README.md) 登记并新建 `doc-project/audit/YYYYMMDD-<task>-audit.md`（覆盖审计元信息、需求追溯、红线核查、量化测试证据、Walkthrough 与外部仓零改动核验），最后以维护者身份在 `main` 分支完成中文约定式提交。

相关文档：[返回总纲](README.md) · [仓库总规范](../AGENTS.md)
