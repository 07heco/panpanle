# 盘盘乐

## 新手快速体验

在 `盘盘乐` 目录使用 Node.js 22.12 及以上版本，推荐使用 Node.js 24 LTS。首次克隆后按下面顺序安装并启动演示环境：

```powershell
npm.cmd ci
npm.cmd --prefix frontend ci
npm.cmd --prefix backend ci
npm.cmd run build:web
npm.cmd run demo
```

`demo` 会在本地没有演示数据时自动导入固定种子到 `restored-data/demo-users/`，已有演示账户时复用；如果目标目录包含其他账户，命令会停止并保护原数据。演示账户为 `test_user_01`、`test_user_02`、`test_user_03`，统一使用测试密码 `PanPanle-Test-Only-2026!`。也可以运行 `npm.cmd run demo:setup` 只初始化数据，再运行 `npm.cmd run demo:start` 启动演示服务。演示数据与手动导入的 `restored-data/three-users/` 相互独立。

Kafka + Flink 社区实时分析需要 Docker Compose、Kafka、Flink、事件桥接程序和结果消费者单独运行，不会随 `npm.cmd run demo` 自动启动。完整步骤见 [`streaming/README.md`](streaming/README.md)。使用演示账户接入实时分析时，主服务、桥接程序和结果消费者必须共用 `restored-data/demo-users/`。

## 运行盘盘乐

上面的 `npm.cmd start` 不会自动导入演示账户，仍按原有方式读取项目 `data/`。已有本地账户或正式数据时继续使用该命令。

```powershell
npm.cmd ci
npm.cmd --prefix frontend ci
npm.cmd --prefix backend ci
npm.cmd run build:web
npm.cmd start
```

- 访问 [历史查询](http://localhost:3000/history/) 选择离线双榜的交易日，查看单日行情、个股走势和涨停统计，也可使用高级 SQL 查询。
- [行情终端](http://localhost:3000/terminal/) 提供行情宽表、个股图表和排行榜。[行情首页](http://localhost:3000/) 是无需构建即可打开的经典入口。
- [账户](http://localhost:3000/account/) 提供登录、保持在线设置、资料和改密。模拟交易、委托、资产分析和存档历史可从账户进入。
- [数据中心](http://localhost:3000/data-center/) 可直接打开历史页首屏的离线双榜。
- [市场概览](http://localhost:3000/market/) 显示行情样本的涨跌分布、地区地图及地区板块成分股。
- [社区](http://localhost:3000/community/) 支持全站、个股、行业和地区讨论。[模拟盘收益榜](http://localhost:3000/returns/) 按服务端存档计算日、周和总收益，持仓明细仅本人可见。
- [旧版数据中心](http://localhost:3000/?view=offline) 可通过原有链接直达离线榜单。
- 新旧页面默认读取 `public/data/offline/` 的原榜单。启用 Java 批次后，摘要和年度榜单按同一批次读取。榜单中的股票链接打开现有个股页。

## 分开开发

在两个终端分别启动后端和前端。

```powershell
npm.cmd --prefix backend start
npm.cmd run dev:web
```

从 [Vite 开发入口](http://localhost:5173/terminal/) 打开行情终端。前端目录包含 Vue 和经典页面，开发服务器只把 `/api/*` 和 `/data/offline/*` 转给 Express。Vite 默认连接 `http://localhost:3000`，可以通过 `PANPANLE_SERVER_URL` 指定后端。只检出 `frontend/` 时，可以在该目录执行 `npm ci` 和 `npm run build`，由 `dist/` 提供静态页面。只检出 `backend/` 时，可以执行 `npm ci` 和 `npm start` 并配置所需的数据路径。

- `/api/*` 保留原有请求方式、字段、单位和业务错误。经典行情请求见 `frontend/legacy/js/api.js`。扩展行情每次最多处理 50 只股票。
- 账户存档使用原有令牌和 `revision` 接口。版本冲突返回当前存档。历史 API 见 `backend/modules/history.js`，成交额使用查询服务返回的口径。
- `/data/offline/daily_stats.json` 提供摘要。摘要含 `batchId` 时，按同一批次请求 `/data/offline/batches/<batchId>/topn/<year>.json`。默认榜单沿用 `/data/offline/topn/<year>.json`。

桌面端执行 `npm.cmd run app`。窗口会在本地服务开始监听后打开，使用与浏览器一致的页面地址。已有 Web 服务占用 3000 端口时，结束该实例后可用相同地址启动桌面端。

Windows 下也可双击根目录的 `启动行情.bat` 启动服务；使用 `安装计划任务.bat` 注册并立即运行净值任务，使用 `卸载计划任务.bat` 移除该任务。三个入口都调用当前 Git 项目的 `server.js` 和 `scripts/`，不依赖 1203 目录。

## 回归检查

```powershell
npm.cmd test
```

Windows 已安装 Edge 时测试可直接运行。其他环境先执行 `npx.cmd playwright install chromium`（Linux 或 macOS 使用 `npx`）。可以用 `PANPANLE_TEST_BROWSER` 选择浏览器。

测试用临时 Express 实例和固定行情数据，覆盖新旧账户、历史服务失败重试、离线榜单对照、5,200 行虚拟滚动、旧画线恢复、手机窄屏和切换 K 线周期后的响应顺序。服务器使用临时账户和缓存目录。榜单回归读取 `tests/fixtures/offline/` 的小样本，可从干净检出运行。

### 待验收项

- 在交易时段抽查全 A 股冷启动的基础报价、市场概览刷新和分时竞价来源。回归测试用固定样本验证了基础报价先显示、扩展字段后更新，以及切页后丢弃迟到响应。

## 单机练习和账户存档

- 现有 Hadoop 练习用 1990 年分区即可，包含 29 行、9 个交易日。单机运行与结果转换见 [Hadoop 离线链路](hadoop/README.md)。

## 账户与净值运维

- `npm run doctor -- --json`：只读检查账户、会话、交易存档、事件日志和净值备份。
- `node scripts/user-report.js <账号> --json`：输出脱敏账户摘要和事件类型，不输出密码、令牌或交易明细。
- `npm run equity:task`：以 dry-run 方式检查净值缺口；正式任务使用 `node scripts/equity-task.js`，任务与服务内调度共享锁文件。
- `powershell -File scripts/install-equity-task.ps1 -GenerateOnly`：只生成 Windows 任务配置，不注册任务。
- 事件日志、账户数据、净值备份和任务生成文件属于运行数据，不提交到 Git；修复前先使用 `--dry-run`。
- 离线数据边界：当前 Git 的发布摘要截止 2026-11-27，1203 更新目录额外包含 2026-11-30 的摘要和 2026 年榜单记录；当前 Hadoop 输入清单仍截止 2026-11-12。11-30 数据未直接复制进本分支，待确认数据来源、批次清单和发布范围后再作为独立数据提交。
- 所有业务页面需先登录。登录后，自选股和模拟盘存档按账户同步。同一账号从多端更新时，过期版本会被拒绝，页面会载入最新存档并提示重试。
- 经典账户页的「模拟盘存档历史」可恢复最近 50 个已覆盖版本。恢复沿用当前账号，生成新版本，并保留操作前已保存的存档。
- 模拟盘审计写入账户数据目录下的 `state/trade/_audit.jsonl`，记录操作时间、账户摘要、操作类型及已知版本号。审计写入失败时服务端输出日志，存档接口仍以实际保存结果为准。
- 旧版服务端存档按原用户名读取。旧文件名可能对应多个账户时，保留旧文件，分别初始化账户的独立存档。
- 在服务停止写入期间，可用 `node scripts/account-backup.js backup data backup-data` 备份。用 `node scripts/account-backup.js restore backup-data restored-data` 恢复到新目录。通过 `PANPANLE_DATA_DIR` 指定要读取的数据目录。
- 三用户测试导出可先用 `node scripts/import-user-data.js <导出目录> restored-data/three-users --dry-run` 预检，再去掉 `--dry-run` 写入新的本地目录。导入工具会校验清单、转换账户级存档和头像归属，不覆盖已有目录；会话、社区帖子和事件日志不会从导出包伪造恢复。隔离预览使用独立端口和缓存，避免与常规服务共用运行状态：

```powershell
$env:PANPANLE_DATA_DIR = (Join-Path (Get-Location) 'restored-data/three-users')
$env:PANPANLE_CACHE_DIR = (Join-Path (Get-Location) 'restored-data/three-users-cache')
$env:PANPANLE_DISABLE_EQUITY_SCHEDULER = '1'
$env:PORT = '3001'
npm.cmd start
```

结束服务后在同一 PowerShell 窗口清除以上变量，再启动常规服务。

- 仓库内的三账户演示种子位于 `tests/fixtures/three-users/`，只包含脱敏后的测试账户、模拟交易、自选板块、最近浏览和通用头像。拉取仓库后如需使用这三个账户，先在项目根目录执行一次：

```powershell
node scripts/import-user-data.js tests/fixtures/three-users restored-data/three-users --dry-run
node scripts/import-user-data.js tests/fixtures/three-users restored-data/three-users

$env:PANPANLE_DATA_DIR = (Resolve-Path 'restored-data/three-users').Path
$env:PANPANLE_CACHE_DIR = (Join-Path (Get-Location) 'restored-data/three-users-cache')
$env:PANPANLE_DISABLE_EQUITY_SCHEDULER = '1'
npm.cmd start
```

目标目录已存在时导入工具会拒绝覆盖，请先停止使用该目录的服务并另行备份或指定新的目标目录。测试账户为 `test_user_01`、`test_user_02`、`test_user_03`，统一使用测试密码 `PanPanle-Test-Only-2026!`；该密码只用于本地演示，不能用于生产账户。`tests/fixtures/three-users/` 由 Git 管理，`restored-data/three-users/` 是本地运行数据，继续被 `.gitignore` 排除。

## 本地数据配置

正式行情、账户和离线结果由运行环境提供。现有本地路径继续适用，可通过以下变量配置独立运行或联调环境。

运行 `npm.cmd run data:status` 可检查本地证券名单缓存、离线榜单、历史行情和 Hadoop 输入是否已准备，并报告名单缓存的完整度与更新时间。上述大数据目录不纳入 Git：干净克隆后需要按运行环境提供对应目录；测试使用 `tests/fixtures/offline/`，不会依赖本机生产数据。缺少正式数据时，检查命令会明确返回错误，避免把空页面误判为功能完整。

| 环境变量 | 用途 |
| --- | --- |
| `PANPANLE_DATA_DIR` | 正式账户与模拟盘存档，默认项目的 `data/` |
| `PANPANLE_MARKET_DATA_DIR` | 日线、分钟线和指数历史文件 |
| `PANPANLE_CACHE_DIR` | 进程可写的行情缓存，联调实例可配置单独目录 |
| `PANPANLE_OFFLINE_DIR` | 默认榜单目录，可指向 `tests/fixtures/offline/` 体验小样本 |
| `PANPANLE_RELEASES_DIR` | Java 批次目录和 `current.json` |
| `PANPANLE_HISTORY_URL` | 历史查询服务，默认 `http://127.0.0.1:8765` |
| `PANPANLE_MYSQL_HISTORY_URL` | 可选的 MySQL 历史日线连接，格式为 `mysql://用户名:密码@主机:端口/库名` |

历史查询沿用项目原有本机历史服务，通过 `PANPANLE_HISTORY_URL` 配置。证券名单和历史覆盖检查使用本地 JSON、索引及二进制文件。

## 可选实时社区分析

`streaming/` 提供一条独立的 Kafka + Flink 社区互动趋势链路。它读取现有 `data/user-events.jsonl`，只发送脱敏后的发帖、评论和点赞事件，按 5 分钟窗口生成范围统计，并写入 `data/community-realtime-stats.json`。现有离线 `community-stats.json` 和社区写入接口继续使用原流程。

这条链路默认关闭，Kafka 连接不会进入用户请求路径。干净克隆后的 Docker 前置条件、Kafka/Flink 启动、Topic 创建、SQL 提交、主服务与旁路进程配置、端到端验证、停止方式及常见故障处理，见 [Kafka + Flink 部署说明](streaming/README.md)。应用页面仍由主服务的 `3000` 端口提供，`8081` 默认是 Flink 管理界面；两者用途不同。Kafka 或 Flink 停止时，原有社区功能仍可用。

运行 `npm.cmd --prefix streaming test` 和 `node --test tests/community-realtime-analytics.test.js tests/community-realtime-api.test.js` 可验证桥接、轮转游标、结果文件和实时接口的降级行为。当前 Compose 配置是单 Kafka Broker、一个 Flink JobManager 和一个 TaskManager 的演示环境，不提供高可用集群能力。默认使用 Kafka `9092` 和 Flink UI `8081`，端口冲突时可按部署说明用 `KAFKA_EXTERNAL_PORT` 或 `FLINK_UI_PORT` 覆盖。

查看 BaoStock 历史分时需要能运行 `python`，并在该环境中安装 `baostock`。生成离线批次所需的 JDK 和 Hadoop 见 Hadoop 运行说明。

## A 股证券名单与覆盖状态

项目没有配置交易所机器可读名册或授权数据供应商。当前证券名单使用新浪沪市 `sh_a`、深市 `sz_a` 的完整分页，以及雪球北交所 `bj` 列表作为公开来源。接口报告数量会随上市状态变化；2026-12-05 检查时新浪报告沪市 2318 条、深市 2905 条，雪球报告北交所 358 条。这些数量是数据源自报值，不代表交易所权威核验结果。

名单刷新会核对来源报告总数、分页长度、证券代码和同来源重复记录。完整公开来源名单保存在 `PANPANLE_CACHE_DIR/.equity-universe.json`，默认缓存目录为项目目录。`provider-complete` 表示公开来源分页和记录数校验通过，`stale` 表示当前刷新失败但仍有上次完整缓存，`partial` 表示没有可用的完整名单。证券是否在名单中不由现价是否为零决定。价格、涨跌幅、成交量、成交额和换手率分别按实际来源提供，缺失时保持不可用。

本次全市场覆盖检查使用本地名单 JSON 和 `PANPANLE_MARKET_DATA_DIR` 中的日线索引、二进制文件。历史覆盖报告只读取这些本地文件，并要求名单快照已通过完整分页校验。

从项目根目录运行以下命令，按名单、市场、日期范围和复权口径核对本地日线覆盖。`--from-date` 与 `--to-date` 可选，缺省时统计索引中的全部日期。

```powershell
python scripts/equity-history-coverage.py --universe .equity-universe.json --market-data market-data
python scripts/equity-history-coverage.py --from-date 2025-01-01 --to-date 2025-12-31
```

报告中的 `missing` 表示所选日期范围内没有日线记录的当前有效证券。交易日历不在现有本地文件中，因此报告不会把周末、节假日或未交易日推断为缺失日线。
## MySQL 日线试点

在独立 MySQL 实例的空库中执行 `backend/sql/daily-bars.sql`。脚本创建 `securities` 和 `daily_bars` 两张表。证券按市场和代码唯一识别，日线按证券、复权口径和交易日唯一识别。按证券与日期区间查询使用主键，按交易日查询使用专门的索引。

2025 年样本取沪、深、北交所共 12 只股票的 2,908 条日线。证券名称来自对应年度 CSV，开高低收、成交量和复权标记取本地日线二进制及索引。涨跌幅按同一序列的上一条收盘价计算。缺失的行业、真实成交额、换手率和总市值保留为 `NULL`。

验证覆盖重复导入、价格与复权标记逐行对照、两类查询的索引命中和备份恢复。完整 2025 年试导包含 5,485 只证券、1,311,813 条日线。正式日线首批基线为本地 `hist-day.bin` 和配套索引，共 17,666,072 条，截止 2026-11-12。现有年度 CSV 中更新的日期单独核对来源及复权口径。

设置 `PANPANLE_MYSQL_HISTORY_URL` 后重启后端，即可用 MySQL 读取交易日、行业、证券搜索、单日行情和个股区间走势。为服务端配置目标库的只读账号，密码中的 URL 保留字符需编码。默认 MySQL 8 账号可在连接地址末尾加 `?ssl=%7B%7D` 启用 TLS。如果服务使用本地 CA，再用 `NODE_EXTRA_CA_CERTS` 指定该 CA 的 PEM 文件。成交额和市值在库中以元存储，页面查询与显示使用亿元。缺失字段保留空值。单日查询对同一证券保留一行，同时提供可用的前复权收盘价。个股区间选用覆盖最多的同一复权口径，覆盖相同时优先前复权。高级历史 SQL 继续由 `PANPANLE_HISTORY_URL` 提供。移除 MySQL 连接配置并重启可恢复原有历史查询路径。

可从项目根目录运行导入脚本。以下命令预检 12 只股票的原样本，仅在本地读取索引、二进制日线和年度名称 CSV，并输出条数、复权分布及缺少名称或日线的证券代码。

```powershell
python scripts/import-daily-bars.py --year 2025 --codes 000001 000002 000063 000333 300750 600000 600519 600745 601318 688981 920344 920992
```

写入前先在目标库执行建表 SQL。用 MySQL 8.0.19 或更新版本的客户端和服务端，在预检命令后追加 `--host 127.0.0.1 --port <端口> --user <账号> --database <库名>`。使用 `mysql_config_editor` 管理凭据时，追加 `--login-path <配置名>`。省略 `--codes` 时处理所选年份的全部证券。脚本按证券提交事务，重新运行会按主键更新基础行情，并保留数据库中已有的行业、成交额、换手率和市值。
