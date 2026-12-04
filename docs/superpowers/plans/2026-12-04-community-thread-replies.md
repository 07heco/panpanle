# Community Thread Replies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有社区评论功能中支持回复任意评论（包括回复别人的回复），同时保留小红书式扁平线程展示和当前深色 UI，不新增组件或运行时依赖。

**Architecture:** 继续使用现有 `community/comment` 接口和 `parentCommentId`。该字段直接表示用户点击的回复目标；前端根据评论 ID 索引追溯线程根，将任意深度的回复平铺到主评论下，并用公开昵称显示直接目标。删除回复目标时把子回复回挂到更上一级或提升为顶层，避免悬空引用。

**Tech Stack:** Node.js/Express、Vue 3 Composition API、TypeScript、Playwright、现有 scoped CSS。

**Spec:** 当前对话中用户提出的“能够回复别人的回复”和“小红书式评论区”需求；基线为 `codex/community-comment-ui` 的 `9b0fe16`。

## Global Constraints

- 继续使用 `codex/community-comment-ui`，不再新建社区分支。
- 不新增 Vue 组件、npm 依赖、服务或数据库迁移。
- 评论公开响应只返回公开昵称和头像，不暴露账户名。
- 回复目标必须属于同一帖子；保留登录、禁言、限流、删除权限和通知规则。
- 保持帖子排序、分页、推荐、热度、举报和现有评论计数行为。
- 回复列表保持扁平并统一缩进，不实现无限递归视觉树。
- 不加入评论点赞、表情、语音、图片、位置或评论排序。

## Review Focus

- 回复回复时应保留直接目标昵称，同时仍归属同一主评论线程；Task 1 API 测试和 Task 2 页面测试覆盖。
- 跨帖或不存在的回复目标必须失败且不能写入；Task 1 API 测试覆盖。
- 删除中间回复或主评论不能留下悬空关系；Task 1 删除测试覆盖。
- 多层回复仍按原始顺序扁平展示，不能横向无限缩进；Task 2 页面和 390px 响应式测试覆盖。
- 切换帖子、账号、范围或取消回复不能保留旧目标；Task 2 页面测试覆盖。

### Task 0: 验证正确的预览 worktree

**Files:** 不修改源码；使用 `盘盘乐-community-v1` worktree。

- [ ] 确认 `git switch codex/community-comment-ui` 后工作区无源码改动。
- [ ] 在该 worktree 运行 `npm.cmd run build:web`。
- [ ] 从该 worktree 启动后端服务并使用空闲端口；不要使用指向 sibling `盘盘乐` worktree 的 Vite 5173 进程。
- [ ] 打开社区页，确认页面使用当前分支的 `comment-composer` 胶囊输入框，而非旧版 `form-panel`。

Expected: 预览 URL 和静态资源均来自 `盘盘乐-community-v1`。

### Task 1: 后端允许回复任意评论

**Files:**
- Modify: `backend/modules/community.js` 评论创建和删除逻辑。
- Test: `tests/community.spec.js` 现有回复、通知和评论删除测试附近。

**Contract:** 请求、持久化和列表响应中的 `parentCommentId` 都表示用户直接点击回复的评论 ID；顶层评论没有该字段。`replyToNickname` 返回直接目标的公开昵称，通知发给直接被回复者。现有一层回复的数据语义不变。

- [ ] **Step 1: Add a failing API regression test**

新增 `community allows replies to replies while preserving the direct target`：创建主评论、第一层回复和第二层回复；第二层请求和列表响应都以第一层回复 ID 为 `parentCommentId`，并显示第一层回复者的公开昵称；断言通知发给第一层回复者、跨帖目标和无效目标均被拒绝，且不泄露账户名。

- [ ] **Step 2: Verify the current implementation fails**

Run: `npx.cmd playwright test tests/community.spec.js --grep "allows replies to replies" --workers=1`

Expected: 因当前“暂不支持嵌套回复”限制而失败。

- [ ] **Step 3: Allow arbitrary direct targets without changing the field contract**

保留同帖目标查找和无效目标校验。仅移除 `parent?.parentCommentId` 的拒绝条件；继续把用户点击的评论 ID写入 `parentCommentId`，由 `decorateComments` 根据该直接目标生成 `replyToNickname` 和通知目标。旧评论无需迁移。

- [ ] **Step 4: Reparent children when a reply is deleted**

删除中间回复时，将它的直接子回复的 `parentCommentId` 改为被删评论原来的 `parentCommentId`；删除主评论时沿用已有行为，将其直接回复提升为普通顶层评论。不得连带删除其他用户的回复。

- [ ] **Step 5: Verify API, notifications, and deletion**

Run: `npx.cmd playwright test tests/community.spec.js --grep "allows replies to replies|comment authors and post authors can remove comments|notifications cover comments" --workers=1`

Expected: 新回复、直接目标通知、删除授权和回挂测试全部通过。

- [ ] **Step 6: Commit the backend stage**

```text
feat(community): 支持回复评论回复
```

### Task 2: 前端显示扁平回复线程并开放回复入口

**Files:**
- Modify: `frontend/src/Community.vue` 的 `groupComments`、回复状态和评论行模板。
- Test: `tests/community.spec.js` 现有折叠回复和评论输入测试附近。

**Contract:** 任意回复深度都归入其主评论的 `CommentThread`；保留顶层评论顺序、前两条回复默认展示、更多回复展开，以及直接目标昵称提示。

- [ ] **Step 1: Add a failing page interaction test**

新增 `community can reply to a visible reply from the thread`：从页面点击一条回复的“回复”按钮，确认输入框显示目标昵称，提交后新回复出现在同一主评论线程且正文标明直接回复对象。

- [ ] **Step 2: Verify the current UI fails**

Run: `npx.cmd playwright test tests/community.spec.js --grep "reply to a visible reply" --workers=1`

Expected: 由于回复行隐藏回复按钮而失败。

- [ ] **Step 3: Group arbitrary-depth replies without recursive rendering**

更新 `groupComments`，使用评论 ID 索引沿 `parentCommentId` 追溯线程根并加入循环保护；所有后代回复均按原始顺序放进根评论线程。每条回复保持同一缩进层级，继续通过 `replyToNickname` 标示直接目标。

- [ ] **Step 4: Allow replying to every comment row**

移除仅顶层评论显示回复按钮的条件。`reply(post, item)` 继续将被点击评论 ID 作为请求目标；删除按钮及其权限保持不变。切换账号、范围、帖子及取消回复继续清理旧目标。

- [ ] **Step 5: Verify UI, mobile layout, and build**

Run:

```powershell
npm.cmd run build:web
npx.cmd playwright test tests/community.spec.js --workers=1
npx.cmd playwright test tests/responsive-ui.spec.js --workers=1
```

Expected: 社区交互全通过，390px 手机视口没有横向溢出，原有折叠/展开和输入框行为保持不变。

- [ ] **Step 6: Review the correct preview and commit the frontend stage**

在 Task 0 的 URL 检查顶层评论、回复回复、展开/收起和圆角输入区；若发现具体布局问题，只在现有 `Community.vue` 内修正并重跑相关测试。

Commit title: `feat(community): 展示扁平回复线程`

### Task 3: 全量回归与分支集成准备

**Files:** Review `backend/modules/community.js`、`frontend/src/Community.vue`、`tests/community.spec.js`。

- [ ] 检查账户隐私、同帖校验、直接目标通知、删除回挂、排序和评论计数。
- [ ] Run `npm.cmd test -- --workers=4`；Expected: build succeeds and all tests pass.
- [ ] Run `git diff --check` and `git status --short --branch`；Expected: no whitespace errors and no unintended changes.
- [ ] 仅在全部验证和代码审查通过后，将 `codex/community-comment-ui` 整体合入项目最终确定的目标分支。`codex/community-v1` 和 `codex/community-analytics-v1` 已是当前分支祖先，不要重复合并到当前子分支。
- [ ] 若目标分支在此期间有新提交，先核对共同基线和冲突，再决定合并或变基方式；不要覆盖并行修改。

## Self-Review Notes

- API 继续使用现有 `community/comment` 路由和 `parentCommentId` 字段，不新增回复关系字段。
- 旧的单层评论仍能通过根评论 ID 正常展示和通知。
- 线程展示始终扁平，不创建新 Vue 组件，也不改社区其它版块。
- 页面截图的旧版差异由 Task 0 的正确 worktree 预览核验，不把旧 Vite 目录当成当前分支。
