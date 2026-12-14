// Checks every pattern override with Java's own regex engine, which is the one the mod uses.
// Run from the repository root (CI does this):
//   java -cp gson.jar tools/CheckPatterns.java
// For each override: the expression compiles, is not longer than the mod accepts, has exactly
// the named groups it lists, and matches every example in full.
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
