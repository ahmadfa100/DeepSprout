using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal static partial class GraduationDemoSeed
{
    private const string GardenSeedAction = "GraduationDemoGardenHistorySeeded";

    // Backfill completed practice history in the verified fixture, leaving its live assignments intact.
    private static async Task SeedGardenHistory(DeepSproutV5DbContext db, PracticeCatalog catalog,
        long institutionId, long adminId, DateTime now, CancellationToken ct)
    {
        if (await db.Set<AuditEvent>().AnyAsync(row => row.ResourceKind == nameof(Organization) &&
            row.ResourceId == institutionId && row.Action == GardenSeedAction, ct)) return;

        var initiative = await (from row in db.Initiative
                                join terms in db.InitiativeRevision on row.CurrentRevisionId equals (long?)terms.Id
                                where row.InstitutionId == institutionId && terms.InitiativeId == row.Id &&
                                    terms.Title == CurrentInitiativeTitle && row.Status == "Published"
                                select row).SingleOrDefaultAsync(ct);
        if (initiative is null) return;

        var coachEmails = new[] { Email("coach01").ToUpperInvariant(), Email("coach02").ToUpperInvariant() };
        var groups = await (from coach in InitiativeStaffAccess.Active(db, "Coach", now)
                            join team in InitiativeGroupRecords.Groups(db, initiative.Id)
                                on (long?)coach.Id equals team.CoachStaffAppointmentId
                            join person in db.Person on coach.PersonId equals (long?)person.Id
                            where team.CoachPersonId == person.Id && team.Status == "Open" &&
                                team.CoachAssignedAtUtc <= now && coachEmails.Contains(person.NormalizedEmail)
                            orderby person.NormalizedEmail
                            select team).ToArrayAsync(ct);
        if (groups.Length != 2 || groups[0].CoachPersonId == groups[1].CoachPersonId) return;

        var placements = InitiativeGroupRecords.CurrentStudents(db, initiative.Id);
        var rosters = new List<GroupMembership[]>();
        for (var index = 0; index < groups.Length; index++)
        {
            var groupId = groups[index].Id;
            var studentEmails = Enumerable.Range(1 + index * 10, 10)
                .Select(number => Email($"student{number:00}").ToUpperInvariant()).ToArray();
            var roster = await (from placement in placements
                                join person in db.Person on placement.PersonId equals (long?)person.Id
                                where placement.GroupId == groupId && placement.StartedAtUtc <= now &&
                                    studentEmails.Contains(person.NormalizedEmail)
                                orderby person.NormalizedEmail
                                select placement).Take(3).ToArrayAsync(ct);
            if (roster.Length != 3) return;
            rosters.Add(roster);
        }

        await catalog.LockCatalog(ct);
        var exercises = await catalog.Published(ct);
        var types = new[] { "visual-observation", "digital-judgment" };
        for (var index = 0; index < groups.Length; index++)
        {
            var exercise = exercises.FirstOrDefault(row => row.Type == types[index] && row.Level == 1)
                ?? throw new InvalidOperationException("A scored practice for the demo Group Garden is unavailable.");
            var version = await catalog.Pin(exercise, now, ct)
                ?? throw new InvalidOperationException("A demo Group Garden practice could not be pinned.");
            await SeedReviewedPractice(db, groups[index], rosters[index], version, now, ct);
        }

        db.Add(PersonalRecords.Audit(adminId, nameof(Organization), institutionId, GardenSeedAction,
            new { initiativeId = initiative.PublicId, groups = 2, contributions = 6 }, now));
        await db.SaveChangesAsync(ct);
    }

    private static async Task SeedReviewedPractice(DeepSproutV5DbContext db, OperationalGroup group,
        GroupMembership[] roster, PracticeVersion version, DateTime now, CancellationToken ct)
    {
        var practice = PracticeExercise.Read(version.ContentJson)
            ?? throw new InvalidOperationException("The pinned demo practice could not be read.");
        var assignedAt = new[] { now.AddMinutes(-10), group.CoachAssignedAtUtc!.Value,
            roster.Max(row => row.StartedAtUtc!.Value), version.PublishedAtUtc }.Max();
        var reviewedAt = now >= assignedAt ? now : assignedAt;
        var coach = group.CoachPersonId!.Value;
        var assignment = new Assignment
        {
            PublicId = Guid.NewGuid(), GroupId = group.Id, AuthorPersonId = coach,
            Status = "Closed", Title = practice.Title, PracticeVersionId = version.Id,
            Instructions = "Complete the scored practice and submit it for coach review.",
            ReviewMode = "CoachReview", RevisionNo = 1, StartsAtUtc = assignedAt, DueAtUtc = reviewedAt,
            CreatedAtUtc = assignedAt
        };
        db.Add(assignment);
        await db.SaveChangesAsync(ct);

        foreach (var member in roster)
        {
            var person = member.PersonId!.Value;
            var recipient = new AssignmentRecipient
            {
                AssignmentId = assignment.Id, PersonId = person, Status = "Approved", LastAttemptNo = 1,
                AssignedRevisionNo = 1, AssignedAtUtc = assignedAt, CreatedAtUtc = assignedAt
            };
            var attempt = new PracticeAttempt
            {
                PublicId = Guid.NewGuid(), PersonId = person, PracticeVersionId = version.Id, Source = "Assignment",
                Status = "Completed", Valid = true, ScoreValue = 1m, OutcomeCode = PracticeCatalog.Reward,
                StartedAtUtc = assignedAt, EndedAtUtc = reviewedAt, CreatedAtUtc = assignedAt
            };
            db.AddRange(recipient, attempt);
            await db.SaveChangesAsync(ct);
            // Synthetic responses are based on the pinned practice's answer key.
            db.Add(PersonalRecords.Audit(person, nameof(PracticeAttempt), attempt.Id, "PracticeAnswersSubmitted",
                new { answers = practice.Key, mode = "standard", observed = practice.Type == "visual-observation" }, reviewedAt));
            var submission = new SubmissionAttempt
            {
                RecipientId = recipient.Id, AttemptNo = 1, PracticeAttemptId = attempt.Id, SubmissionMethod = "Written",
                Body = "Completed the scored group practice.", SubmittedAtUtc = reviewedAt, CreatedAtUtc = reviewedAt
            };
            db.Add(submission);
            await db.SaveChangesAsync(ct);
            db.Add(new ReviewDecision
            {
                AttemptId = submission.Id, ReviewerPersonId = coach, Decision = "Approved",
                Feedback = "Good work on the scored practice.", DecidedAtUtc = reviewedAt, CreatedAtUtc = reviewedAt
            });
        }
        await db.SaveChangesAsync(ct);
    }
}
