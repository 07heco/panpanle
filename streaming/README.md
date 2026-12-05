# Community Kafka + Flink

This directory contains an optional real-time analytics sidecar. It reads the existing `data/user-events.jsonl` audit stream, publishes hashed community actions to Kafka, aggregates five-minute activity windows in Flink, and writes the latest scope metrics to `data/community-realtime-stats.json`.

The main Node.js request path does not connect to Kafka. The existing offline `community-stats.json` workflow remains the default source for the community analytics endpoint.

## Local services

```powershell
cd streaming
docker compose up -d --build
```

Create the topics after Kafka is ready:

```powershell
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:29092 --create --if-not-exists --topic community.events.v1 --partitions 1 --replication-factor 1
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:29092 --create --if-not-exists --topic community.analytics.v1 --partitions 1 --replication-factor 1
```

Submit the SQL job from the JobManager container:

```powershell
docker compose exec flink-jobmanager /opt/flink/bin/sql-client.sh -f /opt/panpanle-flink/community-analytics.sql
```

The SQL connector is added by `flink/Dockerfile`. Containers use `kafka:29092`, while the host-side Node bridge uses `127.0.0.1:9092`.

Run the bridge and result consumer from the project root with a persistent user hash salt:

```powershell
$env:PANPANLE_STREAM_USER_SALT = 'replace-with-a-local-secret-at-least-16-chars'
npm.cmd --prefix streaming ci
npm.cmd --prefix streaming run bridge
npm.cmd --prefix streaming run consume
```

Set `PANPANLE_REALTIME_ANALYTICS=1` when starting the main server to expose the optional `/api/user/community/realtime-analytics` endpoint. The endpoint is disabled by default.

The first version reports five-minute interaction trends. It does not replace the existing snapshot-based hot-post analysis and does not ingest market quotes. The bridge and Flink job use at-least-once delivery with event-ID de-duplication retained for seven days; this does not provide strict end-to-end exactly-once guarantees.

## Tests

```powershell
npm.cmd --prefix streaming test
node --test tests/community-realtime-analytics.test.js
```
