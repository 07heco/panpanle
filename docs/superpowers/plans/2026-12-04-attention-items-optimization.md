# 留意事项增量优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补齐 `盘盘乐1203更新版/留意.txt` 中尚未完全落实的登录保持在线入口和行情数据分级加载行为，同时保持已验证的资产分析自然月逻辑不变。

**Architecture:** 沿用现有经典页面、`PanpanleSession` 和 `QuoteBoard` 的请求链路做最小增量。登录保持在线只增加登录表单的模式选择，并复用已有 `PanpanleSession.store(token, mode)`；行情按现有调用边界保持三层优先级：个股分析当前股票的报价/分时/盘口/逐笔为最高层，当前股票板块和用户点击的板块成分为第二层，全市场行情表快照补全为最低层。优先级通过暂停最低层后台任务实现，不建立全局请求调度器。

**Tech Stack:** 原生 JavaScript、Vue/Vite 页面壳、Express API、Playwright。

**Spec:** `盘盘乐1203更新版/留意.txt`

## Global Constraints

- Git 项目是唯一主线，1203 目录只作为行为参考。
- 不修改服务端会话有效期、账户数据格式、行情接口字段和资产净值计算口径。
- 不引入新的队列服务、第三方依赖或全局请求调度框架。
- 每个阶段先运行定向测试，再运行 `git diff --check`，通过后独立 Conventional Commit。
- 资产分析自然月范围和初始收益率已有回归测试，本计划只复核，不重写。
- 不把 `data/`、行情缓存、离线运行数据或构建产物提交到 Git。

## Review Focus

- 登录页选择“3 小时”后，刷新页面仍应保持登录到期时间，且不能被默认 24 小时覆盖；由登录保持在线测试覆盖。
- 选择“不保持在线”后，令牌只能位于 `sessionStorage`，新标签页不应伪造为已登录；由浏览器会话测试覆盖。
- 账户设置中的已有保持在线弹窗必须继续工作；由现有 retention 回归测试覆盖。
- 个股分析当前股票的报价、分时、盘口、逐笔请求必须独立于全市场补数；当前代码由 `App.selectSymbol` 并发触发这些请求，优化不得把它们串到后台队列；由分析页请求测试覆盖。
- 当前股票关联板块在个股分析主请求完成后发起，用户点击的板块成分在 `QuoteBoard.openSector` 发起；两者不得等待全市场补数，并在切换股票/板块后丢弃旧结果；由板块请求测试覆盖。
- 全市场后台补数只能在行情表页面运行，不能阻塞前两层请求，也不能在切换页面后回写旧代数据；由暂停、恢复和代际测试覆盖。
- 上月资产不得重新引入跨月日期，本月和上月曲线首点仍应为 0%；由现有 `asset-periods.spec.js` 复跑确认。

### Task 1: 登录页保持在线选择

**Files:**
- Modify: `frontend/legacy/index.html` 登录表单密码字段下方
- Modify: `frontend/legacy/js/user.js` 登录、注册和模式初始化逻辑
- Test: `tests/workspace.spec.js`

**Interfaces:**
- Consumes: 现有 `PanpanleSession.mode()`, `PanpanleSession.store(token, mode)` 和 `PanpanleSession.renderKeepAlive()`。
- Produces: 登录表单中的 `data-keepalive` 控件，值固定为 `24h`、`3h`、`off`；登录和注册成功时使用当前控件值调用 `PanpanleSession.store`。

- [ ] **Step 1: 写失败测试**

  在 `tests/workspace.spec.js` 增加浏览器测试：登录页密码下方可见三个保持在线选项；选择 `3h` 后完成注册，断言 `tdx_keepalive=3h` 且 `tdx_session_exp` 约为 3 小时；选择 `off` 后断言令牌位于 `sessionStorage`、不在 `localStorage`。

- [ ] **Step 2: 运行定向测试确认失败**

  运行：`npm.cmd test -- tests/workspace.spec.js --workers=1`

  预期：新增登录页选择测试失败，已有账户保持在线测试保持通过。

- [ ] **Step 3: 实现最小改动**

  在经典登录表单密码下方复用现有 `.ka-opt` 样式增加三个按钮或等价单选控件；`UserMod.login` 和 `UserMod.register` 成功后读取当前选择，将模式作为第二参数传给 `PanpanleSession.store`。默认值保持现有 `24h`，账户设置弹窗继续调用同一套存储逻辑。

- [ ] **Step 4: 运行测试确认通过**

  运行：`npm.cmd test -- tests/workspace.spec.js --workers=1`

  预期：该文件全部通过，覆盖 24 小时、3 小时、不保持在线、刷新和新标签页行为。

- [ ] **Step 5: 检查并提交**

  运行：`git diff --check`

  提交：`git commit -m "feat(account): expose login retention choices"`

### Task 2: 行情三层优先级与后台补数隔离

**Files:**
- Modify: `frontend/legacy/js/quoteboard.js` `refreshSnapshotQuotes`、`autoLoadMore` 及后台批次排序辅助逻辑
- Modify: `frontend/legacy/js/app.js` 个股分析请求状态或页面切换钩子（仅在现有状态无法判断页面时）
- Test: `tests/quotes-regressions.spec.js`

**Interfaces:**
- Consumes: `App.view`、`App.secid`、`App.stockRequests`、`this.kind`、`this.qbSecids`、`this._vbWin`、`this.qbGen` 和现有接口。
- Produces: 后台补数只在 `App.view === 'quote' && this.kind === 'quote'` 时运行；离开行情表时停止取新批次，回到行情表后从未完成批次继续。后台批次在行情表内按当前可见窗口优先、其余批次其次排序。个股分析和板块请求继续走现有直接调用路径，不加入该后台队列。

- [ ] **Step 1: 写失败测试**

  增加三组测试：个股分析打开时，`/api/quote`、`/api/trends`、`/api/orderbook`、`/api/details` 和 `/api/stock-boards` 不因全市场补数而等待；点击板块后，`/api/sector-stocks` 立即返回并在切换板块后丢弃旧响应；构造过期全市场快照后，进入个股分析时不再发新的 `/api/watchlist-ex` 后台批次，返回行情表后继续补数并优先当前可见窗口批次。

- [ ] **Step 2: 运行定向测试确认失败**

  运行：`npm.cmd test -- tests/quotes-regressions.spec.js --workers=1`

  预期：新增的优先级和暂停/恢复断言失败，现有冷启动、部分分页和迟到响应测试保持通过。

- [ ] **Step 3: 实现最小改动**

  在 `refreshSnapshotQuotes` 和 `autoLoadMore` 的入口增加页面/视图条件：个股分析和板块页面只保留当前直接请求，后台全市场批次停止取新任务；已完成响应仍必须经过现有代际和页面检查。回到行情表后恢复未完成补数。在行情表内部再按当前可见窗口与批次的交集数量稳定排序；不把个股分析、板块接口改造成共享队列，不改变批次大小 50、并发数 4、失败退避、`liveTick`、缓存和接口字段。

- [ ] **Step 4: 运行测试确认通过**

  运行：`npm.cmd test -- tests/quotes-regressions.spec.js --workers=1`

  预期：三层优先级、后台暂停/恢复测试以及现有行情回归测试全部通过。

- [ ] **Step 5: 检查并提交**

  运行：`git diff --check`

  提交：`git commit -m "perf(quotes): prioritize active rows during refresh"`

### Task 3: 全量验证与资产边界复核

**Files:**
- Test only: `tests/asset-periods.spec.js`, `tests/workspace.spec.js`, `tests/quotes-regressions.spec.js`
- Review only: `frontend/legacy/js/asset-analysis.js`, `frontend/legacy/js/browser-session.js`

- [ ] **Step 1: 运行资产边界回归**

  运行：`npm.cmd test -- tests/asset-periods.spec.js --workers=1`

  预期：本月显示 12-01 至当前日，上月显示上月 1 日至上月末，初始收益率为 `0.00%`。

- [ ] **Step 2: 运行完整验证**

  运行：`npm.cmd test`

  预期：构建通过，全部测试通过。

- [ ] **Step 3: 做最终仓库检查**

  运行：`git diff --check; git status --short --branch`

  预期：无空白错误；仅保留本次两个功能提交，运行数据和缓存未进入工作区。

- [ ] **Step 4: 提交验证结果**

  不新增代码提交；记录完整测试结果、分支和两个功能提交，随后再进行前后端联调预览。

## Scope Check

- 已覆盖 `留意.txt` 四项：数据优先级、登录保持在线选项、上月自然月边界、本月/上月零基准收益率。
- 后两项已有实现和测试，本计划只复核，避免无必要重构。
- 未纳入 2026-11-30 离线数据迁移、服务端会话 TTL 调整、Vue 独立账户页重写和新的全局请求调度器，因为这些都超出当前文档的实际要求或会扩大风险。
