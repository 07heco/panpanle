# 盘盘乐 · Hadoop 离线批处理链路

## 单机小样本

在有 JDK 和 Hadoop 的 Linux 或 WSL 中进入 `hadoop` 目录，选择一个新的输出目录。

```bash
bash run_hadoop.sh samples target/demo-sample 10 > target-demo.log 2>&1
python3 publish_hadoop.py --input samples --output target/demo-sample --log target-demo.log
```

仓库自带两个交易日的演示 CSV。已有全量数据的本机也可以用 `input/year=1990` 运行原示例。单机模式在本地文件系统运行。Reducer 同时输出统计和榜单，涨幅榜仅收录正涨幅，跌幅榜仅收录负涨幅，并列按股票代码升序。默认网页继续读取原产物。执行转换时加 `--activate` 可以显式启用该批次。

项目采用**双模式架构**：

```
离线模式（本目录）                             在线模式（盘盘乐 Web 终端）
全历史日线 1766 万根 → 年份分区 CSV → HDFS      实时行情拉取（腾讯/新浪/东财）
                     → MapReduce 每日涨跌榜      → K线/分时渲染、画线、十字光标
                     → 统计 + 年切片 JSON        → 模拟交易（T+1/涨跌停/手续费）、账户
                              │                        │
                              └──── 前端「数据中心」展示 ┘
```

## 数据规模（全量）

当前 Git 的 Hadoop 输入清单截止 2026-11-12；1203 更新目录中的 2026-11-30 离线结果属于额外运行批次，未直接并入当前输入或发布目录。若后续纳入交付，应先重新生成对应 `year=2026` 分区、`_manifest.json` 和前端摘要/榜单，并单独验证批次一致性。

| 项目 | 数值 |
|---|---|
| 股票数 | 5,708 只 |
| 日线总根数 | **17,666,072 根** |
| 交易日数 | **8,833 个（1990-12-19 ~ 2026-11-12）** |
| 导出 CSV | 1.1 GB / 37 个年份分区文件 |
| 导出耗时 | 约 41 秒（单遍流式扫描，内存恒定） |

## 文件说明

| 文件 | 作用 |
|---|---|
| `export_hdfs.py` | 从 `market-data/hist-day.bin` 单遍流式导出全量日线为 CSV。默认**按交易年份分区** `input/year=YYYY/part-00000.csv`；加 `--by-date` 输出日级分区 `date=YYYYMMDD/` |
| `DailyTopN.java` | MapReduce 作业（Mapper/Reducer/Driver）：按 date 输出涨幅榜 / 跌幅榜 TopN |
| `streaming/mapper.py` `streaming/reducer.py` | 同一任务的 Hadoop Streaming 版（免编译） |
| `run_local.py` | 本地模拟运行器：把输入按 48MB 分块跑 Map→Shuffle→Reduce，复现全量结果并产出前端 JSON；也可直接吃真实 MR 输出 |
| `input/` | 导出的分区 CSV（对应 HDFS 的 `/user/<user>/ppl/input`） |

### 为什么按「年」分区而不是「日」

8833 个交易日若每天一个文件，会产生近 9000 个几十 KB 的小文件：NameNode 元数据压力大、`hdfs dfs -put` 极慢、MapReduce 要起大量 map task。按年分区只有 37 个 10~90MB 的文件，对 HDFS 友好；**按日分组的语义不受影响**——MapReduce 的 key 是 CSV 里的 `date` 字段，分区只是存储布局。

想看日级分区表的目录树（答辩截图用），加 `--by-date` 跑一次即可：`python export_hdfs.py --by-date`。

## 结果文件（分层，避免前端一次加载十几 MB）

| 文件 | 内容 | 体积 |
|---|---|---|
| `public/data/offline/daily_stats.json` | 全部 8833 个交易日的统计摘要（涨/跌/平家数、平均涨跌幅、成交量合计） | 约 400 KB |
| `public/data/offline/topn/<YYYY>.json` | 该年每日涨跌榜 Top10 明细 | 约 200 KB/年 |

前端「数据中心」页首屏只加载摘要，选中某天后按年份拉取对应明细切片（同一年只请求一次）。

## 快速开始（本地，无 Hadoop）

```bash
cd hadoop
python export_hdfs.py        # 全量导出（1766 万行，约 41 秒）
python run_local.py          # 全量 Map/Reduce，生成统计 + 年切片
```

刷新网页 → 顶栏「数据中心」→ 下拉框可选 8833 个交易日，`‹ 更早 / 更晚 ›` 逐日翻阅，点榜单任意一行直接进入个股分析。

只想要最近一年：`python export_hdfs.py --days 250`。

## 在 Hadoop 集群上运行

### 1. 上传数据

```bash
hdfs dfs -mkdir -p /user/student/ppl
hdfs dfs -put -f input /user/student/ppl/
hdfs dfs -du -h /user/student/ppl/input          # 应显示 37 个 year=* 目录，合计约 1.1GB
hdfs dfs -ls /user/student/ppl/input/year=2026
```

### 2a. Java MapReduce

```bash
javac -classpath $(hadoop classpath) -d classes DailyTopN.java
jar -cvf DailyTopN.jar -C classes .
hadoop jar DailyTopN.jar DailyTopN --cluster /user/student/ppl/input /user/student/ppl/output/topn
hdfs dfs -cat /user/student/ppl/output/topn/part-r-00000 | head
```

### 2b. Hadoop Streaming（不想编译 Java 时）

```bash
hadoop jar $HADOOP_HOME/share/hadoop/tools/lib/hadoop-streaming-*.jar \
  -files streaming/mapper.py,streaming/reducer.py \
  -mapper "python mapper.py" -reducer "python reducer.py" \
  -input /user/student/ppl/input -output /user/student/ppl/output/topn
```

> Streaming 版 reducer 的 `TOP_N` 常量默认 10，需要 Top20 时改这个常量。

### 3. 结果回流前端

```bash
hdfs dfs -get /user/student/ppl/output/topn/part-r-00000 ./
python run_local.py --from-hdfs-result part-r-00000 --engine "Hadoop MapReduce (YARN)"
```

页面元信息一行随即显示 `引擎 Hadoop MapReduce (YARN)`，并保留全量统计（此时统计由本地扫描 input 补齐，行数仍为 1766 万）。

## 数据格式

输入 CSV 列：`code,name,date,open,high,low,close,volume,pct_chg`
- `pct_chg` =（今收 − 昨收）/ 昨收 × 100，2 位小数；停牌复牌首根无昨收取 0
- 价格为前复权口径（`adjust=raw` 的票为不复权，见 `stocks.csv`）
- `hist-day.bin` 二进制布局：每根 24 字节 = 日期 `u32(yyyymmdd)` + 开/高/低/收 `i32(×1000)` + 成交量 `f32`

MapReduce 输出列：`date  UP|DOWN  rank  code  name  open  high  low  close  pct  volume`（制表符分隔，含开高低收）

## 可扩展的离线任务（论文素材）

- 个股振幅 / 波动率聚合（按 code 分组，Reduce 端聚合）
- 行业板块成交额与涨跌家数统计（需板块映射表 join）
- MA5 / MA10 / RSI 批量技术指标计算（窗口函数，体现计算密集）
- 相似 K 线检索（Map 端输出形态指纹，Reduce 端聚类）
- 模拟交易流水回流：用户成交记录 → HDFS → 胜率 / 盈亏分布分析
