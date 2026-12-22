namespace DeepSprout.Web.Services;

// Builds Visual Observation drafts from DeepSprout's own designed scene tokens ("sage-circle", "ink-square", …),
// the same tokens the published practices use. No image is generated: the practice screen draws these tokens.
// Every question and its answer are computed from the grid by this code, so the key is always correct.
// Level 3 scenes (maps, routes, pattern rules) are designed by hand and are not generated here.
internal static class AzmVisualScenes
{
    internal sealed record Question(string Prompt, string[] Options, int Answer, string Explanation);
    internal sealed record Board(string Label, string[] Cells);
    internal sealed record Scene(string Title, string Subtitle, int Columns, Board[] Boards, Question[] Questions);

    private static readonly string[] Colors = ["sage", "ochre", "ink", "clay"];
    private static readonly string[] Shapes = ["circle", "triangle", "square", "diamond", "ring", "cross", "arch"];
    private static readonly string[] Rows = ["top", "middle", "bottom"];
    private static readonly string[] Labels = ["Sorting tray", "Stamp sheet", "Display shelf", "Seed tray", "Tile board", "Button box"];
    private static readonly string[] Names =
        ["upper-left", "top-center", "upper-right", "middle-left", "center", "middle-right", "lower-left", "bottom-center", "lower-right"];

    internal static Scene Create(int level, string theme, int seed)
    {
        var random = new Random(seed);
        // The label names a real object in the designed scene ("Seed tray"), so a free-text theme only chooses it when it matches one.
        var label = Labels.FirstOrDefault(item => item.Equals(theme.Trim(), StringComparison.OrdinalIgnoreCase)) ?? Labels[random.Next(Labels.Length)];
        // Four different shapes, so each question can name a piece by its shape alone.
        var shapes = Shapes.OrderBy(_ => random.Next()).Take(4).ToArray();
        var cells = Enumerable.Repeat(".", 9).ToArray();
        foreach (var (shape, slot) in shapes.Zip(Enumerable.Range(0, 9).OrderBy(_ => random.Next()).Take(4)))
            cells[slot] = $"{Colors[random.Next(Colors.Length)]}-{shape}";

        if (level <= 1)
        {
            var questions = new List<Question>();
            var filled = Enumerable.Range(0, 9).Where(i => cells[i] != ".").OrderBy(_ => random.Next()).ToArray();
            var at = filled[0];
            questions.Add(Choose(random, $"What was in the {Names[at]} compartment?", Shape(cells[at]), shapes.Select(Title),
                $"The {Shape(cells[at]).ToLowerInvariant()} sat in the {Names[at]} compartment."));
            var row = filled[1] / 3;
            questions.Add(Choose(random, $"Which row held the {Shape(cells[filled[1]]).ToLowerInvariant()}?", Title(Rows[row]),
                [.. Rows.Select(Title), $"The {label.ToLowerInvariant()} held no {Shape(cells[filled[1]]).ToLowerInvariant()}"],
                $"The {Shape(cells[filled[1]]).ToLowerInvariant()} was in the {Rows[row]} row."));
            var countRow = random.Next(3);
            var count = cells.Skip(countRow * 3).Take(3).Count(cell => cell != ".");
            questions.Add(Choose(random, $"How many shapes occupied the {Rows[countRow]} row?", Number(count), ["None", "One", "Two", "Three"],
                $"The {Rows[countRow]} row held {Number(count).ToLowerInvariant()} shape{(count == 1 ? "" : "s")}."));
            var colored = filled[2];
            questions.Add(Choose(random, $"What colour was the {Shape(cells[colored]).ToLowerInvariant()}?", Title(Color(cells[colored])), Colors.Select(Title),
                $"The {Shape(cells[colored]).ToLowerInvariant()} was {Color(cells[colored])}."));
            return new Scene($"The {label.ToLowerInvariant()}", "Remember the positions, shapes and colours.", 3,
                [new Board(label, cells)], questions.ToArray());
        }

        // Level 2: the same tray later, after one piece moved to an empty compartment.
        var after = cells.ToArray();
        var moved = Enumerable.Range(0, 9).Where(i => cells[i] != ".").OrderBy(_ => random.Next()).First();
        var target = Enumerable.Range(0, 9).Where(i => cells[i] == ".").OrderBy(_ => random.Next()).First();
        after[target] = cells[moved];
        after[moved] = ".";
        var stayed = Enumerable.Range(0, 9).Where(i => cells[i] != "." && i != moved).OrderBy(_ => random.Next()).First();
        var movedName = Shape(cells[moved]).ToLowerInvariant();
        var change = new List<Question>
        {
            Choose(random, "Which piece moved between the two boards?", Shape(cells[moved]), shapes.Select(Title),
                $"Only the {movedName} changed compartment."),
            Choose(random, $"Where did the {movedName} end up?", Title(Names[target]), Names.Select(Title),
                $"The {movedName} moved from the {Names[moved]} compartment to the {Names[target]} compartment."),
            Choose(random, $"What stayed in the {Names[stayed]} compartment?", Shape(cells[stayed]), shapes.Select(Title),
                $"The {Shape(cells[stayed]).ToLowerInvariant()} kept its place in the {Names[stayed]} compartment."),
            Choose(random, $"Which compartment did the {movedName} leave empty?", Title(Names[moved]), Names.Select(Title),
                $"The {movedName} started in the {Names[moved]} compartment.")
        };
        return new Scene($"The {label.ToLowerInvariant()}, later", "Compare the first board with the second.", 3,
            [new Board("First", cells), new Board("Later", after)], change.ToArray());
    }

    // Four options: the correct one plus three different distractors, in a shuffled order.
    private static Question Choose(Random random, string prompt, string correct, IEnumerable<string> pool, string explanation)
    {
        var options = pool.Where(option => option != correct).Distinct().OrderBy(_ => random.Next()).Take(3).Append(correct)
            .OrderBy(_ => random.Next()).ToArray();
        return new Question(prompt, options, Array.IndexOf(options, correct), explanation);
    }

    private static string Shape(string cell) => Title(cell.Split('-')[1]);
    private static string Color(string cell) => cell.Split('-')[0];
    private static string Title(string text) => char.ToUpperInvariant(text[0]) + text[1..];
    private static string Number(int count) => count switch { 0 => "None", 1 => "One", 2 => "Two", _ => "Three" };
}
