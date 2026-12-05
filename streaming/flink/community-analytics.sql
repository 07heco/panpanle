-- Flink SQL 1.19+.
-- The bridge publishes only hashed users and validated community actions.
CREATE TABLE community_events (
  eventId STRING,
  eventTs BIGINT,
  action STRING,
  scopeKey STRING,
  userHash STRING,
  eventTime AS TO_TIMESTAMP_LTZ(eventTs, 3),
  WATERMARK FOR eventTime AS eventTime - INTERVAL '10' SECOND
) WITH (
  'connector' = 'kafka',
  'topic' = 'community.events.v1',
  'properties.bootstrap.servers' = 'kafka:29092',
  'properties.group.id' = 'panpanle-community-flink',
  'scan.startup.mode' = 'earliest-offset',
  'format' = 'json'
);

CREATE TABLE community_analytics (
  windowStart TIMESTAMP_LTZ(3),
  windowEnd TIMESTAMP_LTZ(3),
  scopeKey STRING,
  posts BIGINT,
  comments BIGINT,
  likes BIGINT,
  participants BIGINT
) WITH (
  'connector' = 'kafka',
  'topic' = 'community.analytics.v1',
  'properties.bootstrap.servers' = 'kafka:29092',
  'format' = 'json'
);

INSERT INTO community_analytics
SELECT window_start, window_end, scopeKey,
  SUM(CASE WHEN action = 'post' THEN 1 ELSE 0 END),
  SUM(CASE WHEN action = 'comment' THEN 1 ELSE 0 END),
  SUM(CASE WHEN action = 'like' THEN 1 ELSE 0 END),
  COUNT(DISTINCT userHash)
FROM TABLE(TUMBLE(TABLE community_events, DESCRIPTOR(eventTime), INTERVAL '5' MINUTES))
GROUP BY window_start, window_end, scopeKey;
