namespace DeepSprout.Web.Services;

// Stored in task.Assignment.AssessmentJson. Resources are added through the upload endpoint only.
public sealed record AssignmentAssessment(string[]? Objectives = null, string[]? Deliverables = null,
    decimal? MaxGrade = null, RubricCriterion[]? Criteria = null, AssignmentFile[]? Resources = null)
{
    internal bool Graded => MaxGrade.HasValue;

    internal string? Error()
    {
        if (Objectives?.Length > 10 || Deliverables?.Length > 10)
            return "Add up to 10 learning objectives and 10 deliverables.";
        if ((Objectives ?? []).Concat(Deliverables ?? []).Any(item => string.IsNullOrWhiteSpace(item) || item.Length > 300))
            return "Each objective and deliverable needs text of up to 300 characters.";
        if (MaxGrade is { } max && (max < 1 || max > 1000 || decimal.Round(max, 2) != max))
            return "Choose a maximum grade from 1 to 1000.";
        if (Criteria is not { Length: > 0 }) return null;
        if (MaxGrade is null) return "Set a maximum grade before adding rubric criteria.";
        if (Criteria.Length > 10) return "Add up to 10 rubric criteria.";
        if (Criteria.Any(item => item is null || string.IsNullOrWhiteSpace(item.Id) || item.Id.Length > 40 ||
                string.IsNullOrWhiteSpace(item.Title) || item.Title.Length > 120 || item.Description?.Length > 500 ||
                item.Points <= 0 || decimal.Round(item.Points, 2) != item.Points) ||
            Criteria.Select(item => item.Id).Distinct().Count() != Criteria.Length)
            return "Give each rubric criterion a unique ID, a title and positive points.";
        if (Criteria.Sum(item => item.Points) != MaxGrade)
            return "The rubric points must add up to the maximum grade.";
        return null;
    }

    // Trims text and keeps the server-managed resource list.
    internal AssignmentAssessment Clean(AssignmentFile[]? resources) => this with
    {
        Objectives = Objectives?.Select(item => item.Trim()).ToArray(),
        Deliverables = Deliverables?.Select(item => item.Trim()).ToArray(),
        Criteria = Criteria?.Select(item => item with { Id = item.Id.Trim(), Title = item.Title.Trim(),
            Description = string.IsNullOrWhiteSpace(item.Description) ? null : item.Description.Trim() }).ToArray(),
        Resources = resources is { Length: > 0 } ? resources : null
    };

    internal string? GradeError(string decision, decimal? score, RubricScore[]? scores)
    {
        if (MaxGrade is not { } max)
            return score is null && scores is null ? null : "This assignment is not graded.";
        if (score is null)
            return decision == "NeedsRevision" ? null : "Enter a grade for this decision.";
        if (score < 0 || score > max || decimal.Round(score.Value, 2) != score)
            return $"Enter a grade from 0 to {max:0.##}.";
        if (scores is null) return null;
        if (Criteria is not { Length: > 0 }) return "This assignment has no rubric criteria.";
        if (scores.Length != Criteria.Length || scores.Any(item => item is null || item.Comment?.Length > 500 ||
                Criteria.SingleOrDefault(criterion => criterion.Id == item.Id) is not { } match ||
                item.Points < 0 || item.Points > match.Points || decimal.Round(item.Points, 2) != item.Points) ||
            scores.Select(item => item.Id).Distinct().Count() != scores.Length)
            return "Score every rubric criterion within its points.";
        return scores.Sum(item => item.Points) == score ? null : "The rubric points must add up to the grade.";
    }
}

public sealed record RubricCriterion(string Id, string Title, string? Description, decimal Points);

public sealed record RubricScore(string Id, decimal Points, string? Comment = null);

public sealed record AssignmentFile(Guid Id, string Name, string? Hash = null);
