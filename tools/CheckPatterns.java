// Checks every pattern override with Java's own regex engine, which is the one the mod uses.
// Run from the repository root (CI does this):
//   java -cp gson.jar tools/CheckPatterns.java
// For each override: the expression compiles, is not longer than the mod accepts, has exactly
// the named groups it lists, matches every example in full, and stays fast on lines that almost
// match. The mod runs patterns on the game's own thread without a time limit, so an expression
// like .*.*.*.*! would make the game stutter on ordinary chat lines.
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;
import java.util.stream.Stream;

public class CheckPatterns {
    static final int MAX_REGEX_LENGTH = 1000; // TextPattern.MAX_REGEX_LENGTH in the mod

    /** Characters an expression may read for one line. No pattern in the mod's own code needs this many (2026-12-24). */
    static final int MAX_READS = 1_000_000;

    /** A line that counts how often the regex engine reads it and stops a runaway match. */
    record Counted(String text, int[] reads) implements CharSequence {
        static final class TooSlow extends RuntimeException {
        }

        @Override
        public char charAt(int index) {
            if (++reads[0] > MAX_READS) {
                throw new TooSlow();
            }
            return text.charAt(index);
        }

        @Override
        public int length() {
            return text.length();
        }

        @Override
        public CharSequence subSequence(int start, int end) {
            return new Counted(text.substring(start, end), reads);
        }
    }

    /**
     * Tries lines that begin like the example, repeat one of its characters and then end wrongly:
     * that makes a bad expression try every way to split the repeated part. A pattern that passes is
     * not proven fast; this only catches the usual mistakes.
     */
    static boolean tooSlow(Pattern pattern, String example) {
        for (int i = 0; i < example.length(); i++) {
            String line = example.substring(0, i) + String.valueOf(example.charAt(i)).repeat(100) + '\u0001';
            try {
                pattern.matcher(new Counted(line, new int[1])).matches();
            } catch (Counted.TooSlow | StackOverflowError e) {
                return true;
            }
        }
        return false;
    }

    public static void main(String[] args) throws IOException {
        List<String> problems = new ArrayList<>();
        int checked = 0;
        List<Path> files;
        try (Stream<Path> walk = Files.walk(Path.of("datasets", "patterns"))) {
            files = walk.filter(p -> p.toString().endsWith(".json")).sorted().toList();
        }
        for (Path file : files) {
            JsonObject root = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
            for (JsonElement element : root.getAsJsonArray("overrides")) {
                JsonObject o = element.getAsJsonObject();
                String where = file + ": " + o.get("key").getAsString();
                checked++;
                String regex = o.get("regex").getAsString();
                if (regex.length() > MAX_REGEX_LENGTH) {
                    problems.add(where + ": expression longer than " + MAX_REGEX_LENGTH);
                    continue;
                }
                Pattern pattern;
                try {
                    pattern = Pattern.compile(regex);
                } catch (PatternSyntaxException e) {
                    problems.add(where + ": not a valid Java expression: " + e.getDescription());
                    continue;
                }
                Set<String> listed = new TreeSet<>();
                o.getAsJsonArray("groups").forEach(g -> listed.add(g.getAsString()));
                Set<String> actual = new TreeSet<>(pattern.namedGroups().keySet());
                if (!listed.equals(actual)) {
                    problems.add(where + ": groups lists " + listed + " but the expression has " + actual);
                }
                for (JsonElement example : o.getAsJsonArray("examples")) {
                    if (!pattern.matcher(example.getAsString()).matches()) {
                        problems.add(where + ": does not match its example: " + example.getAsString());
                    }
                    if (tooSlow(pattern, example.getAsString())) {
                        problems.add(where + ": too slow on lines like its example: " + example.getAsString());
                    }
                }
            }
        }
        if (!problems.isEmpty()) {
            System.err.println(problems.size() + " problem(s):");
            problems.forEach(p -> System.err.println("  - " + p));
            System.exit(1);
        }
        System.out.println("OK: " + checked + " pattern override(s) checked with Java regex.");
    }
}
