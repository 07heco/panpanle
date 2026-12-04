# 1203 增量功能迁移实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. 每个任务都必须完成定向测试、全量回归和独立提交后再进入下一任务。

**Goal:** 以当前 Git 管理的 `feat/responsive-ui` 为唯一主线，逐项迁移 `盘盘乐1203更新版/tdx-app` 中已确认、可复用且经过验证的功能行为，保持现有功能兼容并避免引入数据、账户和行情回归。

**Architecture:** 当前项目继续使用 `backend`、`frontend/src` 和 `frontend/legacy` 的现有分层。1203 目录只作为行为和实现参考，不直接复制其目录结构、存档文件名或服务入口；新增功能通过当前项目的 API、账户存储和页面入口接入。每个阶段只处理一个可回滚的功能边界，并用现有 Playwright 测试和新增回归用例证明行为。

**Tech Stack:** Node.js、Express、Vue 3、Vite、原生 JavaScript legacy 页面、Playwright、SQLite/本地行情数据、Windows PowerShell 计划任务。

**Spec:** `盘盘乐1203更新版/留意.txt`、`盘盘乐1203更新版/tdx-app/README.md` 及 1203 目录源码；当前基线为 `feat/responsive-ui` 的 `8eec77d`。

## Global Constraints

- 当前 Git 项目是唯一主线；1203 代码只能逐项移植行为，不能整体覆盖当前文件。
- 1203 的工作区修改不能自动视为正确实现；每项都必须经过当前项目测试或新增回归测试。
- 不改变已有账户、交易、行情和历史查询 API 的现有字段含义；新增字段必须向后兼容。
- 不修改真实用户数据目录；测试必须使用临时目录或现有测试夹具。
- 不使用用户名清洗结果作为唯一账户文件名；账户存储必须使用稳定、无碰撞的账号摘要或 ID。
- 每个有代码变更的阶段必须执行定向测试、`npm test`、`git diff --check`，再单独提交；只有核验没有缺口的阶段不创建空提交。
- 禁止把 1203 的 `data/`、缓存、日志和运行时生成文件直接提交到源码仓库。
- 页面迁移必须同时验证桌面端和 390px 手机端关键操作。

## Review Focus

- 自然月边界：上月不得包含上上月或本月数据，收益率零点必须符合自然月口径。
- 账户隔离：切换账号、并发保存、旧存档恢复不能串号或覆盖有效存档。
- 行情竞态：焦点股票、板块切换和慢响应不能让旧数据覆盖当前数据。
- 服务降级：行情源、分钟曲线和历史服务不可用时必须保留可用旧结果并显示状态。
- 定时任务：撮合、估值和净值重建不能因为页面不可见、服务重启或重复执行而漏算或覆盖正确数据。

### 阶段 0：建立迁移基线和差异矩阵

**目的：** 固定当前代码状态，避免把已存在功能重复迁移，也避免误覆盖用户已有工作。

**文件：**

- 只读检查：当前 Git、`盘盘乐1203更新版/tdx-app`、`README.md`、`留意.txt`。
- 迁移矩阵先作为本计划和工作记录维护，不为“没有代码变更”的核验创建提交。
- 测试基线：现有 `tests/` 全部测试。

**步骤：**

- [ ] 记录当前分支、HEAD、远程状态和工作区状态。
- [ ] 为每个 1203 功能记录来源文件、当前目标模块、数据影响、风险和验收命令。
- [ ] 明确功能状态为“已存在、部分存在、待迁移、仅运行环境增量、待验证”。
- [ ] 执行 `npm test`，记录基线测试数量和结果。
- [ ] 执行 `git diff --check`，确认迁移前工作区无格式错误。
- [ ] 将矩阵中的“已存在”功能从后续迁移任务中排除。
- [ ] 本阶段只产出核验记录，不创建空提交。

### 阶段 1：账户和会话基线验收

**目的：** 先验证当前 Git 已有的账户摘要、存档版本保护和会话保活，不重复迁移已经完成的功能。

**目标文件：**

- 只读检查：`backend/modules/account-state.js`、`backend/modules/accounts.js`、`frontend/legacy/js/account-sync.js`、`frontend/legacy/js/browser-session.js`。
- 测试：`tests/account-state.spec.js`、`tests/community.spec.js`。

**迁移内容：**

- [ ] 确认账号摘要路径、旧存档读取、版本冲突和临时初始状态保护均已覆盖。
- [ ] 确认切换账号不会残留持仓、交易、自选和社区状态。
- [ ] 确认 24 小时、3 小时、不保持在线已由当前会话机制覆盖。
- [ ] 只有发现实际缺口时，才在现有模块中补最小修复和回归测试。

**定向验证：**

```text
npx playwright test tests/account-state.spec.js tests/community.spec.js
```

本阶段没有代码缺口时不提交；若发现缺口，提交标题和正文必须只描述实际修复内容。

### 阶段 2：最近浏览、持仓板块和停牌状态

**目的：** 迁移 1203 中独立、低耦合且用户可直接感知的行情辅助功能。

**目标文件：**

- 新增：`backend/modules/recent.js` 或合并到现有账号状态模块；最终位置在实现前确定，不复制 1203 的旧路径。
- 修改：`backend/server.js`、`frontend/legacy/js/boards.js`、`frontend/legacy/js/app.js`、`frontend/legacy/js/quoteboard.js`。
- 修改：`frontend/legacy/js/watchlist-cols.js`、`frontend/legacy/js/quoteboard.js`、`frontend/legacy/js/app.js`；只有判定逻辑需要复用时才新增停牌辅助模块。
- 测试：新增 `tests/recent.spec.js`、停牌相关 `tests/quotes-regressions.spec.js`。

**迁移内容：**

- [ ] 最近浏览按账号保存，最多 100 条。
- [ ] 重复访问置顶，支持删除单条。
- [ ] 排除指数、无效证券和空代码。
- [ ] 增加只读持仓系统板块，并按市值排序。
- [ ] 持仓板块显示持股日期、成本价和收益字段。
- [ ] 统一停牌判定、名称角标、整行灰显和数值占位。
- [ ] 区分停牌、休市、暂无行情和未上市。
- [ ] 复牌后自动取消停牌状态。

**定向验证：**

```text
npx playwright test tests/recent.spec.js tests/quotes-regressions.spec.js
```

必须覆盖账号切换、100 条上限、删除、停牌/复牌和休市数据。

**提交：**

```text
feat(quotes): 增加最近浏览、持仓板块和统一停牌展示

- 按账号保存最近浏览并限制为 100 条。
- 增加只读持仓板块及持仓扩展字段。
- 统一停牌、休市和暂无行情的展示规则。
- 增加账号隔离和行情状态回归测试。
```

### 阶段 3：焦点行情和请求优先级

**目的：** 将 1203 的焦点股票优先和后台让路机制适配到当前行情服务，改善首屏和个股分析响应。

**目标文件：**

- 修改：`backend/server.js`、`backend/modules/market.js`、`backend/modules/market-overview.js`。
- 修改：`frontend/legacy/js/api.js`、`frontend/legacy/js/app.js`、`frontend/legacy/js/quoteboard.js`、`frontend/legacy/js/chart.js`。
- 测试：`tests/quotes-regressions.spec.js`、`tests/interface-fixes.spec.js`，必要时新增 `tests/focus.spec.js`。

**迁移内容：**

- [ ] 增加焦点股票登记和 TTL。
- [ ] 当前股票请求带上焦点标识。
- [ ] 区分焦点、个股分析板块和普通行情请求优先级。
- [ ] 先核对当前已有的骨架行情、扩展字段延迟加载和旧响应丢弃机制，缺失部分才补充。
- [ ] 将固定轮询改为耗时感知的自适应调度。
- [ ] 个股图表可见性只影响图表刷新，不得影响交易撮合和账户估值。
- [ ] 验证板块切换、切股、返回列表和慢响应竞态。

**定向验证：**

```text
npx playwright test tests/quotes-regressions.spec.js tests/interface-fixes.spec.js tests/focus.spec.js
```

**提交：**

```text
feat(quotes): 增加焦点行情优先级和自适应刷新

- 为当前个股请求增加焦点标识和优先级。
- 保留骨架行情并延迟加载慢字段。
- 防止板块切换和慢响应覆盖当前股票。
- 将行情刷新与交易撮合和账户估值解耦。
```

### 阶段 4：资产分析边界和当日分钟回算

**目的：** 先验证当前资产分析已有的自然月、收益率和本地分钟数据行为，再决定是否有必要引入 1203 的服务端分钟回算。

**目标文件：**

- 待确认后新增：`backend/modules/asset-intraday.js` 或当前后端等价模块。
- 可能修改：`backend/server.js`、`backend/modules/trade-performance.js`。
- 修改：`frontend/legacy/js/asset-analysis.js`、`frontend/legacy/js/chart.js`。
- 测试：`tests/trade-assets.spec.js`，新增 `tests/asset-periods.spec.js`、`tests/asset-intraday.spec.js`。

**迁移内容：**

- [ ] 先用现有本地 `intraday` 和 `equity` 数据验证当日档功能。
- [ ] 只有当前数据无法满足“关闭页面后补算完整分钟曲线”时，才新增服务端分钟回算。
- [ ] 计算分钟仓位和指数对比。
- [ ] 本地数据先显示，服务端分钟曲线返回后替换。
- [ ] 处理服务超时、空持仓、无成交和无行情。
- [ ] 收盘后定格曲线，避免重复计算。
- [ ] 历史缺口支持补算，但不覆盖正确结果。
- [ ] 上月严格限制在自然月范围内。
- [ ] 本月和上月收益率从自然月基准归零。
- [ ] 当日档横轴按真实交易分钟映射。
- [ ] 红蓝交易点按时间戳匹配。

**定向验证：**

```text
npx playwright test tests/trade-assets.spec.js tests/asset-periods.spec.js tests/asset-intraday.spec.js
```

必须测试 2026-12-03、2026-11-30、跨月边界、无成交、首日开户和收盘后场景。

**提交：**

```text
feat(asset): 增加当日分钟净值回算和自然月口径

- 根据持仓分时和成交回放生成当日分钟资产曲线。
- 增加指数对比、收盘定稿和历史缺口补算。
- 修正本月、上月的自然月边界和收益率零点。
- 保留本地兜底并增加分钟曲线失败回归测试。
```

### 阶段 5：账户事件日志、安全摘要和注销状态（条件阶段）

**目的：** 只有确认这些账户审计功能属于当前产品范围时才实施；它们不是现有交易链路的必需依赖。

**目标文件：**

- 新增：`backend/modules/event-log.js`、`backend/modules/admin.js` 或当前等价模块。
- 修改：`backend/modules/accounts.js`、`backend/modules/community.js`、`backend/server.js`。
- 修改：`frontend/src/AccountProfile.vue`、`frontend/src/Community.vue`、`frontend/legacy/js/user.js`。
- 测试：`tests/account-state.spec.js`、`tests/community.spec.js`，新增 `tests/account-events.spec.js`。

**迁移内容：**

- [ ] 记录注册、登录、退出登录和改密事件。
- [ ] 记录发帖、评论和关键账户操作。
- [ ] 增加安全摘要和最近事件查询。
- [ ] 支持软注销并在社区、收益榜中显示注销状态。
- [ ] 修改密码后使其他设备会话失效；若当前会话接口不支持，先单独补会话失效能力。
- [ ] 管理员恢复接口必须有明确权限边界。
- [ ] 事件日志不得记录明文密码、完整令牌或敏感存档内容。
- [ ] 事件日志写入失败不得阻断核心交易操作，但必须可诊断。

**定向验证：**

```text
npx playwright test tests/account-events.spec.js tests/account-state.spec.js tests/community.spec.js
```

**提交：**

```text
feat(account): 增加账户事件轨迹和安全摘要

- 记录账户认证、资料和社区行为事件。
- 增加注销状态、会话失效和安全摘要。
- 保持现有账户和社区接口兼容。
- 增加事件权限和敏感信息过滤测试。
```

### 阶段 6：登录保持时间验收

**目的：** 验收当前 Git 已有的 24 小时、3 小时和不保持在线实现；只有登录入口确实缺少选项时才补 UI。

**目标文件：**

- 只读检查：`frontend/legacy/index.html`、`frontend/legacy/js/user.js`、`frontend/legacy/js/browser-session.js`。
- 条件修改：当前实际登录入口对应文件。
- 测试：`tests/workspace.spec.js`、`tests/legacy.spec.js`。

**迁移内容：**

- [ ] 验证三种保持在线模式、过期、刷新、退出和登录回跳。
- [ ] 验证记住账号与保持会话确实分离。
- [ ] 只有实际失败时才修改登录页面。

**定向验证：**

```text
npx playwright test tests/workspace.spec.js tests/legacy.spec.js
```

本阶段如果当前实现全部通过，不创建提交；若发现缺口，再使用只描述实际修复的 `fix(auth): ...` 提交。

### 阶段 7：净值重建、数据体检和计划任务

**目的：** 只有确认需要脱离页面自动重建净值时，才迁移 1203 的运维工具；先检查工具实际参数和数据目录，不预设不存在的 `--dry-run` 接口。

**目标文件：**

- 新增：`tools/rebuild-equity.js`、`tools/fix-equity-gap.js`、`tools/doctor.js`、`tools/user-report.js`。
- 新增：`tools/equity-task.js`、`tools/install-equity-task.ps1`。
- 修改：`package.json`、`README.md`、必要的 `scripts/` 启动脚本。
- 测试：新增 `tests/tools/equity-rebuild.spec.js` 或脚本级 Node 测试。

**迁移内容：**

- [ ] 工具默认使用当前项目数据目录和账户存储路径。
- [ ] 重建按交易日和北京时间运行。
- [ ] 缺口修复使用日终快照、分钟末点和上一交易日值的明确优先级。
- [ ] 今天的数据不被离线修复任务覆盖。
- [ ] 重建重复执行具有幂等性。
- [ ] 先为重建和缺口修复定义并实现明确的 `--dry-run`，再执行任何写入验证。
- [ ] 计划任务支持开机补跑、日志和失败重试。
- [ ] 安装和卸载脚本不影响已有计划任务。
- [ ] 数据体检报告能识别空账户、注销账号、事件日志和存档异常。

**定向验证：**

```text
node tools/rebuild-equity.js --help
node tools/fix-equity-gap.js --help
node tools/doctor.js --help
npx playwright test tests/data-center.spec.js
```

**提交：**

```text
feat(tools): 增加净值重建和数据体检任务

- 增加净值重建、缺口修复和账户数据体检工具。
- 增加 Windows 计划任务安装、日志和失败重试。
- 适配当前数据目录并保证重复执行幂等。
```

### 阶段 8：离线数据决策和全量验收

**目的：** 只在确认 2026-11-30 等数据属于当前 Git 的交付范围时迁移数据；代码和数据分开验收，避免把运行数据混入源码提交。

**文件：**

- 修改：`README.md`、`hadoop/README.md`、数据清单和启动说明。
- 修改：`tests/` 中的跨模块回归测试。
- 不提交：1203 的账户数据、缓存、日志、构建产物和个人运行环境文件。

**步骤：**

- [ ] 核对 2026-11-30 的离线数据是否需要迁移，并记录“迁移/不迁移”的依据。
- [ ] 核对日摘要、年度榜单、合并榜单和 `_manifest.json` 的日期一致性。
- [ ] 确认 Hadoop 输入、批次发布和数据中心读取使用当前路径。
- [ ] 验证历史服务未启动时页面可以显示明确状态并支持重试。
- [ ] 执行 `npm run build:web`。
- [ ] 执行 `npm test`。
- [ ] 执行桌面 1440px 和手机 390px 的关键页面回归。
- [ ] 执行 `git diff --check`、依赖检查和工作区文件检查。
- [ ] 进行一次完整代码审查，确认没有直接覆盖、重复模块和无关文件。

**提交：**

```text
docs(data): 对齐 1203 数据版本和迁移运行说明

- 更新离线数据、日期清单和批次读取说明。
- 补充历史服务、净值任务和迁移后的启动方式。
- 记录完整回归、数据边界和回滚步骤。
```

## 全量完成标准

- [ ] 每个实际代码变更阶段都有独立提交，提交标题符合 Conventional Commits；纯核验阶段不创建空提交。
- [ ] 每个阶段定向测试通过后才进入下一阶段。
- [ ] 最终 `npm test` 全部通过，且没有新增未解释的失败或跳过。
- [ ] 桌面端和手机端关键页面无横向溢出、操作失效或字段丢失。
- [ ] 账号切换、存档恢复、交易撮合和收益曲线通过跨日测试。
- [ ] 上月、本月、当日和自定义区间的资产曲线日期范围正确。
- [ ] 行情、历史、分钟曲线服务失败时都有可恢复提示。
- [ ] 1203 运行时数据和个人账户数据没有进入源码提交。
- [ ] 最终提交前 `git status` 干净，并在 PR 描述中列出各阶段提交和测试结果。

## 回滚策略

- 每个阶段单独提交，发现问题时优先回滚该阶段提交。
- 数据格式变化必须提供旧格式读取，不直接删除旧字段或旧文件。
- 计划任务和离线工具先以 `--dry-run` 验证，确认输出后再启用写入。
- 资产曲线重建不得覆盖原始成交记录和原始行情数据。
- 如果某一阶段无法保持兼容，应暂停该阶段，不把未验证代码合并到主迁移分支。
