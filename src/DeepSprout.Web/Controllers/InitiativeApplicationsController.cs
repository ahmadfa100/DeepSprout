using System.ComponentModel.DataAnnotations;
using System.Data;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/initiative-applications")]
public sealed partial class InitiativeApplicationsController(DeepSproutV5DbContext db, TimeProvider clock, Entitlements entitlements) : Controller
{
    private const string Resource = "institution.InitiativeApplication";
    private static readonly JsonSerializerOptions ApplicationJson = new(JsonSerializerDefaults.Web);
    private static readonly string[] Statuses = ["Pending", "Queued", "Offered", "Accepted", "Suspended",
        "Rejected", "Withdrawn", "OfferDeclined", "OfferExpired", "Removed", "Completed", "Cancelled", "Blocked", "BlockLifted"];
    private static readonly string[] CannotReapply = ["Pending", "Queued", "Offered", "Accepted", "Suspended", "Blocked", "Completed"];
    private static readonly string[] CanWithdraw = ["Pending", "Queued", "Offered", "Accepted", "Suspended"];

    public sealed record ApplyInput(Guid RequestId, int Revision, [Range(1, 120)] int Age, string? Mode,
        [MaxLength(400)] string? Motivation, bool Consent, bool MeetsRequirements);
    public sealed record DecisionInput(string? Version, [MaxLength(800)] string? Reason);
    private sealed record Answers(int Age, string? Motivation, bool MeetsRequirements);
    private sealed class ApplicationRow
    {
        public required InitiativeApplication Application { get; init; }
        public required Initiative Initiative { get; init; }
        public required InitiativeRevision Terms { get; init; }
        public required string Organizer { get; init; }
        public required string ApplicantName { get; init; }
    }

    private IQueryable<ApplicationRow> Rows() =>
        from application in db.Set<InitiativeApplication>().AsNoTracking()
        join initiative in db.Set<Initiative>().AsNoTracking() on application.InitiativeId equals initiative.Id
        join terms in db.Set<InitiativeRevision>().AsNoTracking()
            on new { Id = application.TermsRevisionId, application.InitiativeId } equals new { terms.Id, terms.InitiativeId }
        join institution in db.Set<Organization>().AsNoTracking() on initiative.InstitutionId equals institution.Id
        join person in db.Set<Person>().AsNoTracking() on application.PersonId equals person.Id
        select new ApplicationRow
        {
            Application = application, Initiative = initiative, Terms = terms,
            Organizer = institution.Name, ApplicantName = person.DisplayName
        };

    [HttpGet("mine")]
    public async Task<IActionResult> Mine([FromQuery] Guid? initiative, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var rows = await Rows().Where(row => row.Application.PersonId == actor &&
                (!initiative.HasValue || row.Initiative.PublicId == initiative.Value))
            .OrderByDescending(row => row.Application.Id).ToListAsync(ct);
        return Ok(rows.Select(row => Summary(row, PersonalRecords.Now(clock))));
    }

    [HttpGet("mine/{id:guid}")]
    public async Task<IActionResult> MyDetail(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var row = await Rows().SingleOrDefaultAsync(item => item.Application.PublicId == id && item.Application.PersonId == actor, ct);
        if (row is null) return NotFound();
        return Ok(await Detail(row, representative: false, ct));
    }

    [HttpGet("owned/{initiativeId:guid}")]
    public async Task<IActionResult> Owned(Guid initiativeId, [FromQuery] string[] status, CancellationToken ct)
    {
        if (status.Any(value => !Statuses.Contains(value))) return BadRequest("Choose a supported application status.");
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var initiative = await db.Set<Initiative>().AsNoTracking().SingleOrDefaultAsync(item => item.PublicId == initiativeId &&
            InstitutionAccess.VerifiedInstitutions(db, actor).Any(org => org.Id == item.InstitutionId), ct);
        if (initiative is null) return NotFound();
        var applications = Rows().Where(row => row.Application.InitiativeId == initiative.Id &&
            InstitutionAccess.VerifiedInstitutions(db, actor).Any(org => org.Id == row.Initiative.InstitutionId));
        if (status.Length > 0) applications = applications.Where(row => status.Contains(row.Application.Status));
        var rows = await applications.OrderBy(row => row.Application.QueuedAtUtc ?? row.Application.SubmittedAtUtc)
            .ThenBy(row => row.Application.Id).ToListAsync(ct);
        var now = PersonalRecords.Now(clock);
        return Ok(rows.Select(row => new { application = Summary(row, now, actor), row.ApplicantName }));
    }

    [HttpGet("owned/{initiativeId:guid}/{id:guid}")]
    public async Task<IActionResult> OwnedDetail(Guid initiativeId, Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var row = await Rows().SingleOrDefaultAsync(item => item.Application.PublicId == id && item.Initiative.PublicId == initiativeId &&
            InstitutionAccess.VerifiedInstitutions(db, actor).Any(org => org.Id == item.Initiative.InstitutionId), ct);
        if (row is null) return NotFound();
        return Ok(await Detail(row, representative: true, ct));
    }

    [HttpPost("{initiativeId:guid}/apply")]
    public async Task<IActionResult> Apply(Guid initiativeId, ApplyInput input, CancellationToken ct)
    {
        if (input.RequestId == Guid.Empty) return BadRequest("Reload the application form before submitting.");
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var initiative = await InitiativeTerms.Lock(db, initiativeId).AsNoTracking().SingleOrDefaultAsync(ct);
        if (initiative is null) return NotFound();
        var person = await db.Set<Person>().AsNoTracking().SingleOrDefaultAsync(item => item.Id == actor &&
            item.Status == "Active" && item.IndividualEnabledAtUtc != null, ct);
        if (person is null) return Forbid();
        var result = await SubmitApplication(initiative, actor, input, "Individual", ct);
        if (result is OkObjectResult) await transaction.CommitAsync(ct);
        return result;
    }

    private async Task<IActionResult> SubmitApplication(Initiative initiative, long actor, ApplyInput input, string capacity, CancellationToken ct)
    {
        var attempts = db.Set<InitiativeApplication>().Where(item => item.InitiativeId == initiative.Id && item.PersonId == actor);
        var retry = await attempts.AsNoTracking().SingleOrDefaultAsync(item => item.PublicId == input.RequestId, ct);
        if (retry is not null) return Ok(Result(retry));
        if (!await db.Set<Organization>().AnyAsync(item => item.Id == initiative.InstitutionId &&
            item.Kind == "Institution" && item.Status == "Verified", ct)) return NotFound();
        var terms = await CurrentTerms(initiative, ct);
        var now = PersonalRecords.Now(clock);
        if (initiative.Status != "Published" || terms is null || terms.EndsAtUtc <= now ||
            terms.ApplicationOpensAtUtc > now || terms.ApplicationClosesAtUtc <= now)
            return Conflict("Applications are closed for this Initiative.");
        if (terms.RevisionNo != input.Revision) return Conflict("The published terms changed. Reopen the Initiative and review them.");
        if (!input.Consent || !input.MeetsRequirements) return BadRequest("Confirm the eligibility requirements and participation consent.");
        if (string.IsNullOrWhiteSpace(InitiativeTerms.Read(terms.PublishedSnapshotJson)?.Consent))
            return Conflict("The published participation consent is unavailable.");
        if (EligibilityError(terms, input.Age, input.Mode) is { } error) return BadRequest(error);
        if (terms.RegistrationFormVersionId.HasValue) return Conflict("This Initiative requires a registration form that is unavailable here.");
        if (await attempts.AnyAsync(item => CannotReapply.Contains(item.Status), ct))
            return Conflict("You already have an application or cannot reapply to this Initiative.");

        var last = await attempts.MaxAsync(item => (int?)item.AttemptNo, ct) ?? 0;
        var application = new InitiativeApplication
        {
            PublicId = input.RequestId, InitiativeId = initiative.Id, PersonId = actor, AttemptNo = last + 1,
            TermsRevisionId = terms.Id, ParticipationMode = input.Mode, Status = "Pending", SubmittedAtUtc = now,
            ConsentAtUtc = now, WithdrawalCutoffAtUtc = Cutoff(terms), CreatedAtUtc = now
        };
        db.Add(application);
        try
        {
            await db.SaveChangesAsync(ct);
            // Phase 3A has a fixed apply form. Keep its answers with the submission event pinned to these terms.
            AddHistory(application, actor, capacity, "Submitted", null, null, now,
                new Answers(input.Age, input.Motivation?.Trim(), input.MeetsRequirements));
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 })
        {
            return Conflict("This application was already submitted or its reference is in use. Reload your applications.");
        }
        return Ok(Result(application));
    }

    [HttpPost("mine/{initiativeId:guid}/{id:guid}/withdraw")]
    public async Task<IActionResult> Withdraw(Guid initiativeId, Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var initiative = await InitiativeTerms.Lock(db, initiativeId).AsNoTracking().SingleOrDefaultAsync(ct);
        if (initiative is null) return NotFound();
        if (!await db.Set<Person>().AnyAsync(item => item.Id == actor && item.Status == "Active", ct)) return Forbid();
        var application = await db.Set<InitiativeApplication>().SingleOrDefaultAsync(item =>
            item.PublicId == id && item.InitiativeId == initiative.Id && item.PersonId == actor, ct);
        if (application is null) return NotFound();
        if (application.Status == "Withdrawn") return Ok(Result(application));
        var terms = await AppliedTerms(application, ct);
        var now = PersonalRecords.Now(clock);
        if (terms is null || !WithdrawalAllowed(application, initiative, terms, now))
            return Conflict("This application cannot be withdrawn. The withdrawal deadline or an Initiative decision may have closed it.");
        var before = application.Status;
        End(application, "Withdrawn", now);
        await InitiativeGroupRecords.EndForAdmission(db, application, actor, "Individual", now, ct);
        AddHistory(application, actor, "Individual", "Withdrawn", before, "Withdrawn by the applicant.", now);
        InAppNotifications.Add(db, actor, Resource, application.Id, "initiative.application.decision", now, status: "Withdrawn");
        await db.SaveChangesAsync(ct);
        if (before is "Accepted" or "Suspended" or "Offered")
        {
            await InitiativeSeats.OfferNext(db, initiative, actor, "Individual", now, ct, entitlements);
            await db.SaveChangesAsync(ct);
        }
        await transaction.CommitAsync(ct);
        return Ok(Result(application));
    }

    [HttpPost("mine/{initiativeId:guid}/{id:guid}/offer/{response:regex(^(accept|decline)$)}")]
    public async Task<IActionResult> RespondToOffer(Guid initiativeId, Guid id, string response, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var initiative = await InitiativeTerms.Lock(db, initiativeId).AsNoTracking().SingleOrDefaultAsync(ct);
            if (initiative is null) return NotFound();
            var application = await db.Set<InitiativeApplication>().SingleOrDefaultAsync(item =>
                item.PublicId == id && item.InitiativeId == initiative.Id && item.PersonId == actor, ct);
            if (application is null) return NotFound();
            var now = PersonalRecords.Now(clock);
            var expected = response == "accept" ? "Accepted" : "OfferDeclined";
            if (application.Status == expected) return Ok(Result(application));
            if (application.Status != "Offered" || application.OfferExpiresAtUtc <= now)
                return Conflict("This seat offer is no longer available.");
            var terms = await CurrentTerms(initiative, ct);
            if (terms is null || !Operational(initiative, terms, now)) return Conflict("This Initiative is closed.");
            if (response == "accept")
            {
                if (!await EligibleApplicant(actor, ct))
                    return Forbid();
                if (await UpdatedTerms(application, terms, ct))
                    return Conflict("Review and acknowledge the updated participation terms before accepting.");
                if (await db.Set<InitiativeApplication>().AnyAsync(item => item.PersonId == actor &&
                        (item.Status == "Accepted" || item.Status == "Suspended"), ct))
                    return Conflict("You already hold an Initiative seat.");
                application.Status = "Accepted";
                application.AcceptedAtUtc = now;
            }
            else End(application, "OfferDeclined", now);
            application.OfferRespondedAtUtc = now;
            AddHistory(application, actor, "Individual", response == "accept" ? "offer-accepted" : "offer-declined", "Offered",
                response == "accept" ? "The applicant accepted the seat offer." : "The applicant declined the seat offer.", now);
            await db.SaveChangesAsync(ct);
            InAppNotifications.Add(db, actor, Resource, application.Id, "initiative.application.decision", now, status: application.Status);
            if (response == "decline")
            {
                await InitiativeSeats.OfferNext(db, initiative, actor, "Individual", now, ct, entitlements);
            }
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return Ok(Result(application));
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 or 1205 })
        {
            return Conflict("The offer changed. Reload your applications.");
        }
        catch (SqlException ex) when (ex.Number == 1205)
        {
            return Conflict("The offer changed. Reload your applications.");
        }
    }

    [HttpPost("owned/{initiativeId:guid}/{id:guid}/{decision}")]
    public Task<IActionResult> Decide(Guid initiativeId, Guid id, string decision, DecisionInput input, CancellationToken ct) =>
        DecideApplication(initiativeId, id, decision, input, false, ct);

    [HttpGet("supervisor/{initiativeId:guid}")]
    public async Task<IActionResult> SupervisorApplications(Guid initiativeId, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var scopes = InitiativeStaffAccess.Active(db, actor, "Supervisor", PersonalRecords.Now(clock));
        if (!await db.Initiative.AnyAsync(item => item.PublicId == initiativeId && scopes.Any(grant => grant.InitiativeId == item.Id), ct))
            return NotFound();
        var rows = await Rows().Where(row => row.Initiative.PublicId == initiativeId && row.Application.PersonId != actor &&
                (row.Application.Status == "Pending" || row.Application.Status == "Queued") &&
                scopes.Any(grant => grant.InitiativeId == row.Initiative.Id))
            .OrderBy(row => row.Application.SubmittedAtUtc).ThenBy(row => row.Application.Id)
            .Select(row => new { row.Application.PublicId, row.Application.RowVersion, row.Application.Status, row.ApplicantName })
            .ToListAsync(ct);
        return Ok(rows.Select(row => new { id = row.PublicId, version = Convert.ToBase64String(row.RowVersion), row.Status, row.ApplicantName }));
    }

    [HttpPost("supervisor/{initiativeId:guid}/{id:guid}/approve")]
    public Task<IActionResult> SupervisorApprove(Guid initiativeId, Guid id, DecisionInput input, CancellationToken ct) =>
        DecideApplication(initiativeId, id, "approve", input, true, ct);

    private async Task<IActionResult> DecideApplication(Guid initiativeId, Guid id, string decision, DecisionInput input,
        bool supervisor, CancellationToken ct)
    {
        var action = decision;
        if (action is not ("approve" or "reject" or "suspend" or "restore" or "remove" or "block" or "lift"))
            return NotFound();
        var reason = string.IsNullOrWhiteSpace(input.Reason) ? null : input.Reason.Trim();
        if (action != "approve" && string.IsNullOrEmpty(reason)) return BadRequest("Give a reason for this decision.");
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var initiative = await InitiativeTerms.Lock(db, initiativeId).AsNoTracking().SingleOrDefaultAsync(ct);
            var now = PersonalRecords.Now(clock);
            if (initiative is null) return NotFound();
            var authorized = supervisor ? await InitiativeStaffAccess.Active(db, actor, "Supervisor", now)
                    .AnyAsync(item => item.InitiativeId == initiative.Id, ct) : await InstitutionAccess.VerifiedInstitutions(db, actor)
                    .AnyAsync(org => org.Id == initiative.InstitutionId, ct);
            if (!authorized) return NotFound();
            var capacity = supervisor ? "Supervisor" : "Representative";
            var application = await db.Set<InitiativeApplication>().SingleOrDefaultAsync(item =>
                item.InitiativeId == initiative.Id && item.PublicId == id, ct);
            if (application is null) return NotFound();
            if (application.PersonId == actor) return Forbid();
            if (Version(application) != input.Version) return Conflict("This application changed. Reload it before deciding.");
            var terms = await CurrentTerms(initiative, ct);
            if (terms is null || !Operational(initiative, terms, now)) return Conflict("This Initiative is closed for admission decisions.");

            var before = application.Status;
            var after = action switch
            {
                "approve" when before is "Pending" or "Queued" => "Accepted",
                "reject" when before is "Pending" or "Queued" => "Rejected",
                "suspend" when before == "Accepted" => "Suspended",
                "restore" when before == "Suspended" => "Accepted",
                "remove" when before is "Accepted" or "Suspended" => "Removed",
                "block" when before is not ("Blocked" or "Completed" or "Cancelled" or "BlockLifted") => "Blocked",
                "lift" when before == "Blocked" => "BlockLifted",
                _ => null
            };
            if (after is null) return Conflict("This decision is unavailable for the current application status.");
            if (action == "block" && await db.Set<InitiativeApplication>().AnyAsync(item =>
                    item.InitiativeId == initiative.Id && item.PersonId == application.PersonId &&
                    item.AttemptNo > application.AttemptNo, ct))
                return Conflict("Open this applicant’s latest application before blocking.");
            if (action is "approve" or "restore")
            {
                var applicant = await db.Set<Person>().FromSqlInterpolated(
                    $"SELECT * FROM [iam].[Person] WITH (UPDLOCK, HOLDLOCK) WHERE [Id] = {application.PersonId}")
                    .AsNoTracking().SingleAsync(ct);
                if (applicant.Status != "Active" || action == "approve" &&
                    applicant.IndividualEnabledAtUtc is null && applicant.EmailVerifiedAtUtc is null)
                    return Conflict("The applicant's account is inactive or its email is unverified.");
            }
            if (action == "approve")
            {
                if (await UpdatedTerms(application, terms, ct))
                    return Conflict("The applicant must acknowledge the updated participation terms before admission.");
                var (appliedTerms, answers) = await AcknowledgedTerms(application, ct);
                if (appliedTerms is null || application.ConsentAtUtc == default ||
                    EligibilityError(appliedTerms, answers?.Age, application.ParticipationMode) is { } ||
                    answers?.MeetsRequirements == false)
                    return Conflict("The application has insufficient eligibility or consent information.");
                if (await db.Set<InitiativeApplication>().AnyAsync(item =>
                    item.PersonId == application.PersonId && (item.Status == "Accepted" || item.Status == "Suspended"), ct))
                    return Conflict("This applicant already holds an Initiative seat.");

                // All admission writes take the Initiative lock first. The count and change commit together.
                if (terms.WaitlistEnabled && terms.OfferHoldHours.HasValue)
                {
                    await InitiativeSeats.OfferNext(db, initiative, actor, capacity, now, ct, entitlements);
                    await db.SaveChangesAsync(ct);
                    if (application.Status == "Offered")
                    {
                        await transaction.CommitAsync(ct);
                        return Ok(Result(application));
                    }
                }
                var used = await InitiativeSeats.Used(db, initiative.Id, now, ct);
                if (used >= Math.Min(InitiativeSeats.MaxSeats, (int)terms.Capacity))
                {
                    if (!terms.WaitlistEnabled) return Conflict("All student seats are taken. The application stays pending review.");
                    if (before == "Queued")
                    {
                        await transaction.CommitAsync(ct);
                        return Ok(Result(application));
                    }
                    after = "Queued";
                    application.QueuedAtUtc = now;
                    reason = "Eligible applicant. All student seats are taken.";
                }
                else
                {
                    // The organization's plan limit on active enrollments across Initiatives (only while enforcement is on).
                    if (await entitlements.EnrollmentBlocked(initiative.InstitutionId, ct) is { } planLimit)
                        return Entitlements.Limit(this, planLimit, "growth");
                    application.AcceptedAtUtc = now;
                    reason ??= "Eligible applicant. Student seat assigned.";
                }
            }
            if (after is "Removed" or "Rejected" or "Blocked")
            {
                End(application, after, now);
                await InitiativeGroupRecords.EndForAdmission(db, application, actor, capacity, now, ct);
            }
            else application.Status = after;
            AddHistory(application, actor, capacity, action, before, reason, now);
            InAppNotifications.Add(db, application.PersonId, Resource, application.Id, "initiative.application.decision", now, status: after);
            await db.SaveChangesAsync(ct);
            if (before is "Accepted" or "Suspended" or "Offered" && after is "Removed" or "Blocked")
            {
                await InitiativeSeats.OfferNext(db, initiative, actor, capacity, now, ct, entitlements);
                await db.SaveChangesAsync(ct);
            }
            await transaction.CommitAsync(ct);
            return Ok(Result(application));
        }
        catch (DbUpdateConcurrencyException)
        {
            return Conflict("This application changed. Reload it before deciding.");
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 or 1205 })
        {
            return Conflict("The decision conflicts with another application change. Reload before trying again.");
        }
        catch (SqlException ex) when (ex.Number == 1205)
        {
            return Conflict("The decision conflicts with another application change. Reload before trying again.");
        }
    }

    private Task<bool> EligibleApplicant(long actor, CancellationToken ct) => db.Set<Person>().AnyAsync(item =>
        item.Id == actor && item.Status == "Active" && (item.IndividualEnabledAtUtc != null || item.EmailVerifiedAtUtc != null), ct);

    private Task<InitiativeRevision?> CurrentTerms(Initiative initiative, CancellationToken ct) =>
        db.Set<InitiativeRevision>().AsNoTracking().SingleOrDefaultAsync(item => item.InitiativeId == initiative.Id &&
            item.Id == initiative.CurrentRevisionId, ct);

    private Task<InitiativeRevision?> AppliedTerms(InitiativeApplication application, CancellationToken ct) =>
        db.Set<InitiativeRevision>().AsNoTracking().SingleOrDefaultAsync(item => item.InitiativeId == application.InitiativeId &&
            item.Id == application.TermsRevisionId, ct);

    private static bool Operational(Initiative initiative, InitiativeRevision terms, DateTime now) =>
        (initiative.Status is "Published" or "RegistrationClosed") && terms.EndsAtUtc > now;

    private static DateTime Cutoff(InitiativeRevision terms) => terms.StartsAtUtc.AddDays(-5);

    // Only admitted participants are subject to the cutoff.
    private static bool WithdrawalAllowed(InitiativeApplication application, Initiative initiative, InitiativeRevision terms, DateTime now) =>
        application.Status is "Pending" or "Queued" or "Offered" ||
        Operational(initiative, terms, now) && CanWithdraw.Contains(application.Status) && now < (application.WithdrawalCutoffAtUtc ?? Cutoff(terms));

    private static string? EligibilityError(InitiativeRevision terms, int? age, string? mode)
    {
        var draft = InitiativeTerms.Read(terms.PublishedSnapshotJson);
        if (draft?.MinAge is int min && (age is null || age < min) ||
            draft?.MaxAge is int max && (age is null || age > max))
            return "Your age does not meet the published eligibility range.";
        if (terms.ParticipationMode == "Hybrid" ? mode is not (null or "Online" or "InPerson") :
            mode != terms.ParticipationMode)
            return "Choose a participation mode offered by this Initiative.";
        return null;
    }

    private static void End(InitiativeApplication application, string status, DateTime now)
    {
        application.Status = status;
        // A later block must preserve the original closure on historical attempts.
        application.EndedAtUtc ??= now;
        application.EndReason ??= status;
    }

    private void AddHistory(InitiativeApplication application, long actor, string capacity, string action,
        string? before, string? reason, DateTime now, Answers? answers = null) =>
        db.Add(new AuditEvent
        {
            ActorPersonId = actor, ActorCapacity = capacity, ResourceKind = Resource, ResourceId = application.Id,
            Action = action, BeforeStatus = before, AfterStatus = application.Status, Reason = reason,
            DetailJson = answers is null ? null : JsonSerializer.Serialize(answers, ApplicationJson), AtUtc = now, CreatedAtUtc = now
        });

    private IQueryable<AuditEvent> History(long id) => db.Set<AuditEvent>().AsNoTracking()
        .Where(item => item.ResourceKind == Resource && item.ResourceId == id);

    private async Task<Answers?> SubmittedAnswers(long id, CancellationToken ct)
    {
        var json = await History(id).Where(item => item.Action == "Submitted").OrderBy(item => item.Id)
            .Select(item => item.DetailJson).FirstOrDefaultAsync(ct);
        if (json is null) return null;
        try { return JsonSerializer.Deserialize<Answers>(json, ApplicationJson); }
        catch (JsonException) { return null; }
    }

    private async Task<object> Detail(ApplicationRow row, bool representative, CancellationToken ct)
    {
        var history = await (from item in History(row.Application.Id)
                             join person in db.Set<Person>() on item.ActorPersonId equals (long?)person.Id into actors
                             from person in actors.DefaultIfEmpty()
                             orderby item.Id
                             select new { item.BeforeStatus, item.AfterStatus, item.Action, item.Reason, item.ActorCapacity,
                                 actor = representative && person != null ? person.DisplayName : null, item.AtUtc }).ToListAsync(ct);
        var draft = InitiativeTerms.Read(row.Terms.PublishedSnapshotJson);
        var current = await CurrentTerms(row.Initiative, ct);
        var needsAcknowledgment = current is not null && await UpdatedTerms(row.Application, current, ct);
        return new { application = Summary(row, PersonalRecords.Now(clock)), row.ApplicantName,
            answers = await SubmittedAnswers(row.Application.Id, ct),
            history = history.Select(item => new { item.BeforeStatus, item.AfterStatus, item.Action, item.Reason,
                item.ActorCapacity, item.actor, atUtc = AsUtc(item.AtUtc) }), row.Terms.RevisionNo,
            consent = draft?.Consent, consentAtUtc = AsUtc(row.Application.ConsentAtUtc), needsAcknowledgment };
    }

    private static string Version(InitiativeApplication application) => Convert.ToBase64String(application.RowVersion);

    private static object Result(InitiativeApplication application) =>
        new { id = application.PublicId, application.Status, version = Version(application) };

    private static DateTime AsUtc(DateTime value) => DateTime.SpecifyKind(value, DateTimeKind.Utc);

    private static object Summary(ApplicationRow row, DateTime now, long? representative = null)
    {
        var a = row.Application;
        return new { id = a.PublicId, version = Version(a), initiativeId = row.Initiative.PublicId,
            initiativeStatus = row.Initiative.Status, row.Organizer, row.Terms.Title, a.Status, a.AttemptNo,
            a.ParticipationMode, submittedAtUtc = AsUtc(a.SubmittedAtUtc),
            acceptedAtUtc = a.AcceptedAtUtc is { } accepted ? AsUtc(accepted) : (DateTime?)null,
            queuedAtUtc = a.QueuedAtUtc is { } queued ? AsUtc(queued) : (DateTime?)null,
            offerExpiresAtUtc = a.Status == "Offered" && a.OfferExpiresAtUtc is { } expires ? AsUtc(expires) : (DateTime?)null,
            canDecide = representative.HasValue && representative.Value != a.PersonId,
            canAcceptOffer = a.Status == "Offered" && a.OfferExpiresAtUtc > now && Operational(row.Initiative, row.Terms, now),
            canDeclineOffer = a.Status == "Offered" && a.OfferExpiresAtUtc > now && Operational(row.Initiative, row.Terms, now),
            canWithdraw = WithdrawalAllowed(a, row.Initiative, row.Terms, now),
            withdrawalCutoffAtUtc = AsUtc(a.WithdrawalCutoffAtUtc ?? Cutoff(row.Terms)),
            operational = Operational(row.Initiative, row.Terms, now) };
    }
}
