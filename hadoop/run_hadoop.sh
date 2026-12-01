#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if (( $# < 2 || $# > 3 )); then
  echo 'Usage: bash run_hadoop.sh <input> <new-output-dir> [top]' >&2
  exit 2
fi
hadoop_bin=${HADOOP_BIN:-hadoop}
mkdir -p target/classes
classpath=$("$hadoop_bin" classpath)
java_bin=${JAVA_HOME:+$JAVA_HOME/bin/}
"${java_bin}javac" -encoding UTF-8 -cp "$classpath" -d target/classes DailyTopN.java
"${java_bin}jar" cf target/DailyTopN.jar -C target/classes .
"$hadoop_bin" jar target/DailyTopN.jar DailyTopN --local "$1" "$2" "${3:-10}"
