FROM flink:1.19.1-scala_2.12-java17

ADD https://repo1.maven.org/maven2/org/apache/flink/flink-sql-connector-kafka/3.2.0-1.19/flink-sql-connector-kafka-3.2.0-1.19.jar /opt/flink/lib/

# Remote ADD files can be created as root-only files by BuildKit. Flink runs as
# the unprivileged `flink` user and must be able to load the connector at startup.
RUN chmod 644 /opt/flink/lib/flink-sql-connector-kafka-3.2.0-1.19.jar
