import java.io.IOException;
import java.util.Comparator;
import java.util.PriorityQueue;
import java.util.regex.Pattern;

import org.apache.hadoop.conf.Configuration;
import org.apache.hadoop.fs.Path;
import org.apache.hadoop.io.LongWritable;
import org.apache.hadoop.io.Text;
import org.apache.hadoop.mapreduce.Job;
import org.apache.hadoop.mapreduce.Mapper;
import org.apache.hadoop.mapreduce.Reducer;
import org.apache.hadoop.mapreduce.lib.input.FileInputFormat;
import org.apache.hadoop.mapreduce.lib.output.FileOutputFormat;

public class DailyTopN {
    private static final Pattern DATE = Pattern.compile("[0-9]{8}");
    private static final Pattern CODE = Pattern.compile("[0-9]{6}");
    private static final String LIMIT = "panpanle.topn.limit";

    public enum Records { VALID, INVALID, HEADER }

    private static class Row {
        final String[] fields;
        final double change;
        final double volume;

        Row(String line) {
            fields = line.split(",", -1);
            if (fields.length != 9 || !CODE.matcher(fields[0]).matches() || !DATE.matcher(fields[2]).matches()) {
                throw new IllegalArgumentException("Incorrect CSV fields");
            }
            for (int index = 3; index < 9; index++) {
                if (!Double.isFinite(Double.parseDouble(fields[index]))) {
                    throw new IllegalArgumentException("Non-finite number");
                }
            }
            volume = Double.parseDouble(fields[7]);
            if (volume < 0) throw new IllegalArgumentException("Negative volume");
            double pct = Double.parseDouble(fields[8]);
            change = pct == 0 ? 0 : pct;
        }

        String code() { return fields[0]; }
        String date() { return fields[2]; }

        String rank(String side, int position) {
            return String.join("\t", side, String.valueOf(position), code(), fields[1],
                fields[3], fields[4], fields[5], fields[6], fields[8], fields[7]);
        }
    }

    public static class TopMapper extends Mapper<LongWritable, Text, Text, Text> {
        private final Text date = new Text();

        @Override
        protected void map(LongWritable offset, Text value, Context context) throws IOException, InterruptedException {
            String line = value.toString();
            if (line.startsWith("code,") || line.startsWith("\uFEFFcode,")) {
                context.getCounter(Records.HEADER).increment(1);
                return;
            }
            try {
                Row row = new Row(line);
                date.set(row.date());
            } catch (IllegalArgumentException error) {
                context.getCounter(Records.INVALID).increment(1);
                return;
            }
            context.getCounter(Records.VALID).increment(1);
            context.write(date, value);
        }
    }

    public static class TopReducer extends Reducer<Text, Text, Text, Text> {
        private final Text result = new Text();
        private static final Comparator<Row> UP = Comparator
            .comparingDouble((Row row) -> row.change).reversed().thenComparing(Row::code);
        private static final Comparator<Row> DOWN = Comparator
            .comparingDouble((Row row) -> row.change).thenComparing(Row::code);

        @Override
        protected void reduce(Text date, Iterable<Text> values, Context context) throws IOException, InterruptedException {
            int limit = context.getConfiguration().getInt(LIMIT, 10);
            PriorityQueue<Row> gainers = new PriorityQueue<>(limit, UP.reversed());
            PriorityQueue<Row> losers = new PriorityQueue<>(limit, DOWN.reversed());
            long up = 0, down = 0, flat = 0;
            double change = 0, volume = 0;
            for (Text value : values) {
                Row row = new Row(value.toString());
                change += row.change;
                volume += row.volume;
                if (row.change > 0) {
                    up++;
                    add(gainers, UP, row, limit);
                } else if (row.change < 0) {
                    down++;
                    add(losers, DOWN, row, limit);
                } else {
                    flat++;
                }
            }
            result.set(String.join("\t", "STAT", String.valueOf(up), String.valueOf(down),
                String.valueOf(flat), String.valueOf(change), String.valueOf(volume)));
            context.write(date, result);
            writeRank(context, date, "UP", gainers, UP);
            writeRank(context, date, "DOWN", losers, DOWN);
        }

        private void add(PriorityQueue<Row> rows, Comparator<Row> order, Row row, int limit) {
            if (rows.size() < limit) {
                rows.add(row);
            } else if (order.compare(row, rows.peek()) < 0) {
                rows.remove();
                rows.add(row);
            }
        }

        private void writeRank(Context context, Text date, String side, PriorityQueue<Row> rows,
                Comparator<Row> order) throws IOException, InterruptedException {
            Row[] sorted = rows.toArray(new Row[0]);
            java.util.Arrays.sort(sorted, order);
            for (int index = 0; index < sorted.length; index++) {
                result.set(sorted[index].rank(side, index + 1));
                context.write(date, result);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length < 3 || args.length > 4 || !("--local".equals(args[0]) || "--cluster".equals(args[0]))) {
            System.err.println("DailyTopN --local|--cluster <input> <output> [top]");
            System.exit(1);
        }
        int top = args.length == 4 ? Integer.parseInt(args[3]) : 10;
        if (top < 1 || top > 100) throw new IllegalArgumentException("Top N must be between 1 and 100");
        Configuration config = new Configuration();
        if ("--local".equals(args[0])) {
            String scratch = System.getProperty("java.io.tmpdir") + "/panpanle-hadoop-" + System.getProperty("user.name");
            config.set("mapreduce.framework.name", "local");
            config.set("fs.defaultFS", "file:///");
            config.set("hadoop.tmp.dir", scratch);
            config.set("mapreduce.cluster.local.dir", scratch + "/local");
            config.set("mapreduce.jobtracker.staging.root.dir", scratch + "/staging");
            config.setInt("mapreduce.local.map.tasks.maximum", 1);
        }
        config.setInt(LIMIT, top);
        Job job = Job.getInstance(config, "DailyTopN");
        job.setJarByClass(DailyTopN.class);
        job.setMapperClass(TopMapper.class);
        job.setReducerClass(TopReducer.class);
        job.setMapOutputKeyClass(Text.class);
        job.setMapOutputValueClass(Text.class);
        job.setOutputKeyClass(Text.class);
        job.setOutputValueClass(Text.class);
        job.setNumReduceTasks(1);
        FileInputFormat.setInputDirRecursive(job, true);
        FileInputFormat.addInputPath(job, new Path(args[1]));
        FileOutputFormat.setOutputPath(job, new Path(args[2]));
        if (!job.waitForCompletion(true)) System.exit(1);
        System.out.println("DAILY_TOPN_VALID=" + job.getCounters().findCounter(Records.VALID).getValue());
        System.out.println("DAILY_TOPN_INVALID=" + job.getCounters().findCounter(Records.INVALID).getValue());
    }
}
