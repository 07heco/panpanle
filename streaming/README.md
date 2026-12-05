# 社区 Kafka + Flink 实时分析

`streaming/` 是可选的实时分析旁路。它读取主服务已经写入的 `user-events.jsonl`，只把脱敏后的发帖、评论和点赞事件发送到 Kafka，由 Flink 按 5 分钟窗口聚合，再由结果消费者写入 `community-realtime-stats.json`。

主服务的请求路径不会直接连接 Kafka。离线社区热度仍然读取 `community-stats.json`。Kafka 或 Flink 停止时，社区发帖、评论和离线热度功能仍可用。

## 部署前提

- Windows、macOS 或 Linux 均可，Docker Desktop 使用 Linux 容器。下列环境变量示例按 Windows PowerShell 编写；macOS/Linux 将 `npm.cmd` 替换为 `npm`，并用 `export NAME=value` 设置环境变量。
- Docker Desktop 已启动，且 Docker Compose v2 可用。
- Node.js 22.12 或更高版本，推荐 Node.js 24 LTS。
- Git 已安装，仓库已完整克隆。
- 主服务使用的 `PANPANLE_DATA_DIR` 对桥接程序、结果消费者和主服务必须保持一致。
- 默认端口为 Kafka `9092`、Flink 管理界面 `8081`。应用页面仍使用主服务的 `3000`，不要通过 `8081` 打开社区页面。Compose 端口可以用 `KAFKA_EXTERNAL_PORT` 和 `FLINK_UI_PORT` 覆盖。

检查 Docker 和 Compose：

```powershell
docker info
docker compose version
node --version
```

## 首次部署

### 1. 安装项目依赖

在仓库根目录执行：

```powershell
npm.cmd ci
npm.cmd --prefix frontend ci
npm.cmd --prefix backend ci
npm.cmd --prefix streaming ci
npm.cmd run build:web
```

干净克隆后若没有可登录账户，可在仓库根目录初始化本地演示账户：

```powershell
npm.cmd run demo:setup
```

命令会在 `restored-data/demo-users/` 创建隔离的演示数据目录，不会覆盖已有的其他账户数据。演示账号和密码见仓库根目录 README 的“新手快速体验”。后续三个 Node.js 进程都使用这个目录，便于登录后产生社区事件并验证实时链路。macOS/Linux 下使用 `npm run demo:setup`。

### 2. 启动 Kafka 和 Flink

进入 `streaming/` 目录，先检查 Compose 配置，再启动服务：

```powershell
cd streaming
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

正常情况下应看到以下服务：

- `kafka`：Kafka 单节点演示 Broker。
- `flink-jobmanager`：Flink JobManager，默认管理界面为 `http://localhost:8081`。
- `flink-taskmanager`：Flink TaskManager。

Kafka 首次启动可能需要几十秒。确认 Broker 已能响应：

```powershell
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:29092 --list
```

如果命令提示连接被拒绝，先等待几秒后重试，并查看日志：

```powershell
docker compose logs --tail=100 kafka
docker compose logs --tail=100 flink-jobmanager
```

### 3. 创建 Kafka Topic

Topic 不会自动创建，需要执行一次：

```powershell
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:29092 --create --if-not-exists --topic community.events.v1 --partitions 1 --replication-factor 1
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:29092 --create --if-not-exists --topic community.analytics.v1 --partitions 1 --replication-factor 1
```

检查 Topic：

```powershell
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:29092 --list
```

### 4. 提交 Flink SQL 作业

只在当前 Compose 环境还没有该作业时执行一次：

```powershell
docker compose exec flink-jobmanager /opt/flink/bin/sql-client.sh -f /opt/panpanle-flink/community-analytics.sql
```

打开 `http://localhost:8081` 查看 Flink 作业。应能看到社区分析作业处于运行状态。重复提交会创建重复作业，重复提交前先在 Flink 页面停止旧作业。

### 5. 启动主服务、桥接程序和结果消费者

保持 `streaming/` 目录的 Compose 服务运行，另外打开三个终端窗口，并都切换到仓库根目录。若刚才初始化了演示账户，三个窗口都将 `PANPANLE_DATA_DIR` 指向 `restored-data/demo-users`。若使用已有账户，则三个进程都指向同一个现有数据目录。

窗口一启动主服务：

```powershell
$env:PANPANLE_DATA_DIR = (Join-Path (Get-Location) 'restored-data/demo-users')
$env:PANPANLE_REALTIME_ANALYTICS = '1'
$env:PANPANLE_DISABLE_EQUITY_SCHEDULER = '1'
npm.cmd start
```

`PANPANLE_DISABLE_EQUITY_SCHEDULER=1` 适用于本地演示账户。使用常规数据目录时，去掉该行或沿用原有的定时任务配置。

如果使用仓库默认的 `data/` 或其他已有数据目录，窗口一、窗口二和窗口三都要将上面的路径改为同一个绝对路径。macOS/Linux 的主服务环境变量示例：

```sh
export PANPANLE_DATA_DIR="$PWD/restored-data/demo-users"
export PANPANLE_REALTIME_ANALYTICS=1
export PANPANLE_DISABLE_EQUITY_SCHEDULER=1
npm start
```

窗口二启动事件桥接程序：

```powershell
$env:PANPANLE_DATA_DIR = (Join-Path (Get-Location) 'restored-data/demo-users')
$env:PANPANLE_STREAM_USER_SALT = 'replace-with-a-local-secret-at-least-16-chars'
npm.cmd --prefix streaming run bridge
```

macOS/Linux 下在桥接程序窗口设置环境变量：

```sh
export PANPANLE_DATA_DIR="$PWD/restored-data/demo-users"
export PANPANLE_STREAM_USER_SALT='replace-with-a-local-secret-at-least-16-chars'
npm --prefix streaming run bridge
```

窗口三启动结果消费者：

```powershell
$env:PANPANLE_DATA_DIR = (Join-Path (Get-Location) 'restored-data/demo-users')
npm.cmd --prefix streaming run consume
```

macOS/Linux 下在结果消费者窗口设置环境变量：

```sh
export PANPANLE_DATA_DIR="$PWD/restored-data/demo-users"
npm --prefix streaming run consume
```

窗口三无需设置哈希盐。默认 Broker 地址为 `127.0.0.1:9092`。若更改了 Kafka 主机端口，窗口二和窗口三还需设置对应的 `$env:PANPANLE_KAFKA_BROKERS`。哈希盐应保持稳定，长度至少 16 个字符。不要把真实密钥提交到仓库。桥接程序和结果消费者会持续运行，按 `Ctrl+C` 停止。

## 端到端验证

1. 打开 [社区页面](http://localhost:3000/community/) 并登录。
2. 选择总社区、个股、行业或地区范围。
3. 选择有效的证券代码或板块后，发布帖子、评论或点赞。
4. 等待当前 5 分钟窗口结束，实时统计可能需要几十秒到 5 分钟才出现。
5. 检查数据目录下是否生成或更新 `community-realtime-stats.json`，其中应出现对应的 `scopeKey`，例如 `stock:1.600519`、`industry:BK1` 或 `region:diyu_520000`。
6. 社区页面的“实时互动”面板显示窗口数据后，说明 Kafka、Flink、结果消费者和主服务接口已经连通。

可以使用下面的命令检查快照内容：

```powershell
$statsDir = $env:PANPANLE_DATA_DIR
if (-not $statsDir) { $statsDir = Join-Path (Get-Location) 'data' }
Get-Content (Join-Path $statsDir 'community-realtime-stats.json')
```

未设置 `PANPANLE_DATA_DIR` 时，默认读取仓库根目录的 `data/`。macOS/Linux 下可用 `cat "$PANPANLE_DATA_DIR/community-realtime-stats.json"` 查看快照。

## 停止和重新启动

先在运行 Node.js 的窗口按 `Ctrl+C`，然后在 `streaming/` 目录执行：

```powershell
docker compose stop
```

下次启动：

```powershell
docker compose start
```

容器启动后等待 Kafka 就绪，并在 Flink 页面检查作业状态。Flink 作业不会在 JobManager 重启后自动恢复；如果页面中没有社区分析作业，重新执行上面的 SQL 提交命令。随后在三个终端窗口重新启动主服务、桥接程序和结果消费者。

当前 Compose 是单 Broker、单 JobManager、单 TaskManager 的本地演示环境，没有配置 Kafka 数据卷。执行 `docker compose down` 后，容器内 Kafka 历史数据会被删除。主服务的数据目录和已经写入的 `community-realtime-stats.json` 不在 Compose 容器内，仍由主服务数据目录管理。

## 常见问题

| 现象 | 原因和处理 |
| --- | --- |
| `docker info` 连接失败 | Docker Desktop 未启动，或 Docker 引擎未切换到 Linux 容器。启动 Docker Desktop 后重试。 |
| `Bind for 0.0.0.0:8081 failed` | 8081 已被其他服务占用。在执行 Compose 命令的 PowerShell 窗口设置 `$env:FLINK_UI_PORT = '18081'`，再执行 `docker compose up -d`，之后访问 `http://localhost:18081`。Flink 容器内部端口仍是 8081。 |
| Kafka 的 9092 端口被占用 | 在执行 Compose 命令的 PowerShell 窗口设置 `$env:KAFKA_EXTERNAL_PORT = '19092'`，再执行 `docker compose up -d`。在桥接和消费者窗口设置 `$env:PANPANLE_KAFKA_BROKERS = '127.0.0.1:19092'`。容器内部地址仍使用 `kafka:29092`。 |
| Topic 创建时连接被拒绝 | Kafka 还没有完成启动。使用 `docker compose ps` 和 `docker compose logs kafka` 检查，等待后重试。 |
| 提交 SQL 时提示 Kafka connector 缺失 | 重新构建 Flink 镜像：`docker compose build --no-cache flink-jobmanager flink-taskmanager`，然后重新启动并提交 SQL。 |
| Flink 镜像构建时下载 connector 超时 | `flink/Dockerfile` 需要从 Maven Central 下载 Kafka connector。确认 Docker 可以访问外网后重试，或先单独执行 `docker compose build flink-jobmanager flink-taskmanager` 查看完整构建日志。 |
| 桥接程序提示 `PANPANLE_STREAM_USER_SALT` 不足 16 个字符 | 在当前 PowerShell 窗口设置至少 16 个字符的盐，并重新启动桥接程序。 |
| 桥接程序提示 `ECONNREFUSED 127.0.0.1:9092` | Kafka 未运行、端口映射不一致，或桥接程序使用了错误的 Broker 地址。主机进程使用 `127.0.0.1:<外部端口>`，Flink SQL 使用 `kafka:29092`。 |
| 页面显示“实时分析暂不可用” | 确认主服务设置了 `PANPANLE_REALTIME_ANALYTICS=1`，结果消费者正在运行，并且它与主服务使用同一个 `PANPANLE_DATA_DIR`。 |
| 页面显示“当前范围暂无实时互动” | 链路已启用，但该范围当前没有有效事件或 5 分钟窗口尚未结束。先选择有效板块并产生一条帖子、评论或点赞。 |
| 页面能打开但板块列表为空 | 社区页面应访问主服务的 `3000` 端口。`8081` 是 Flink 管理界面，不能用来访问社区页面。 |

## 测试

```powershell
npm.cmd --prefix streaming test
node --test tests/community-realtime-analytics.test.js tests/community-realtime-api.test.js
```

当前 Compose 只用于本地验证，不提供多 Broker、高可用、持久化卷或生产级 exactly-once 保证。桥接程序和 Flink 使用至少一次投递，事件 ID 去重状态保留 7 天。
