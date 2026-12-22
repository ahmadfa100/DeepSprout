SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;   -- required by filtered indexes and JSON CHECKs (sqlcmd defaults to OFF; SSMS to ON)
SET ANSI_NULLS ON;
GO

-- PART 1 ---------------------------------------------------------------------------------------------
USE [master];
GO
IF DB_ID(N'DeepSprout_V5_Demo') IS NULL
BEGIN
    CREATE DATABASE [DeepSprout_V5_Demo] COLLATE Latin1_General_100_CI_AS_SC;
    PRINT N'Created database DeepSprout_V5_Demo.';
END
ELSE PRINT N'Database DeepSprout_V5_Demo already exists; it will not be dropped or overwritten.';
GO
USE [DeepSprout_V5_Demo];
GO
-- Safety guard: skip everything when the v5 schema is already installed, or when the database holds other user tables.
IF OBJECT_ID(N'iam.Person', N'U') IS NOT NULL
BEGIN
    PRINT N'v5 schema already installed in DeepSprout_V5_Demo: schema and demo-data parts are skipped (nothing is dropped).';
    SET NOEXEC ON;
END
ELSE IF EXISTS (SELECT 1 FROM sys.tables WHERE is_ms_shipped = 0)
BEGIN
    PRINT N'DeepSprout_V5_Demo contains other user tables: this script refuses to modify it. Use an empty database.';
    SET NOEXEC ON;
END
GO

-- PART 2 ---------------------------------------------------------------------------------------------
-- SCHEMA CREATION. SQL Server 2019+ ; all names are bracketed ; every FK is added after all tables exist.

-- 2.1 Schemas
IF SCHEMA_ID(N'iam') IS NULL EXEC(N'CREATE SCHEMA [iam] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'org') IS NULL EXEC(N'CREATE SCHEMA [org] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'personal') IS NULL EXEC(N'CREATE SCHEMA [personal] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'lab') IS NULL EXEC(N'CREATE SCHEMA [lab] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'recovery') IS NULL EXEC(N'CREATE SCHEMA [recovery] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'activity') IS NULL EXEC(N'CREATE SCHEMA [activity] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'shield') IS NULL EXEC(N'CREATE SCHEMA [shield] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'institution') IS NULL EXEC(N'CREATE SCHEMA [institution] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'coach') IS NULL EXEC(N'CREATE SCHEMA [coach] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'task') IS NULL EXEC(N'CREATE SCHEMA [task] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'session') IS NULL EXEC(N'CREATE SCHEMA [session] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'provider') IS NULL EXEC(N'CREATE SCHEMA [provider] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'forms') IS NULL EXEC(N'CREATE SCHEMA [forms] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'community') IS NULL EXEC(N'CREATE SCHEMA [community] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'partnership') IS NULL EXEC(N'CREATE SCHEMA [partnership] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'governance') IS NULL EXEC(N'CREATE SCHEMA [governance] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'ops') IS NULL EXEC(N'CREATE SCHEMA [ops] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'files') IS NULL EXEC(N'CREATE SCHEMA [files] AUTHORIZATION dbo;');
IF SCHEMA_ID(N'billing') IS NULL EXEC(N'CREATE SCHEMA [billing] AUTHORIZATION dbo;');
GO

-- 2.2 Tables: primary keys, defaults, CHECK constraints, plain UNIQUE constraints. Foreign keys are added in 2.3 so circular references (root <-> revision) are safe.
-- (1/63) iam.Person — One identity for every person, in every workspace. Also holds the password hash and the platform-staff role.
CREATE TABLE [iam].[Person] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Person_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [DisplayName] nvarchar(160) NOT NULL,
    [NormalizedEmail] nvarchar(320) NULL,
    [EmailVerifiedAtUtc] datetime2(3) NULL,
    [Status] nvarchar(24) NOT NULL CONSTRAINT [DF_Person_Status] DEFAULT ('Active'),
    [IndividualEnabledAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Person_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [PasswordHash] nvarchar(400) NULL,
    [FailedLoginCount] smallint NOT NULL CONSTRAINT [DF_Person_FailedLoginCount] DEFAULT (0),
    [LockedUntilUtc] datetime2(3) NULL,
    [PlatformRole] nvarchar(16) NULL,
    CONSTRAINT [PK_Person] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Person_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Person_Status] CHECK (Status IN ('Active','Suspended','Closed')),
    CONSTRAINT [CK_Person_PlatformRole] CHECK (PlatformRole IS NULL OR PlatformRole IN ('Admin','Moderator','ContentEditor'))
);
GO
-- (2/63) iam.OtpChallenge — Short-lived one-time codes for email verification, email change and password reset.
CREATE TABLE [iam].[OtpChallenge] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PersonId] bigint NULL,
    [NormalizedEmail] nvarchar(320) NOT NULL,
    [Purpose] nvarchar(24) NOT NULL,
    [CodeHash] varbinary(64) NOT NULL,
    [AttemptCount] smallint NOT NULL CONSTRAINT [DF_OtpChallenge_AttemptCount] DEFAULT (0),
    [ExpiresAtUtc] datetime2(3) NOT NULL,
    [ConsumedAtUtc] datetime2(3) NULL,
    [Status] nvarchar(24) NOT NULL CONSTRAINT [DF_OtpChallenge_Status] DEFAULT ('Issued'),
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_OtpChallenge_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_OtpChallenge] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_OtpChallenge_Purpose] CHECK (Purpose IN ('SignUp','SignIn','Invitation','EmailChange','Recovery')),
    CONSTRAINT [CK_OtpChallenge_Status] CHECK (Status IN ('Issued','Consumed','Expired','Locked'))
);
GO
-- (3/63) iam.ConsentRecord — What a person agreed to (privacy notice, Digital Shield telemetry), which text version, and when.
CREATE TABLE [iam].[ConsentRecord] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PersonId] bigint NOT NULL,
    [PurposeCode] nvarchar(80) NOT NULL,
    [NoticeVersion] nvarchar(64) NOT NULL,
    [Decision] nvarchar(16) NOT NULL,
    [DecidedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ConsentRecord_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_ConsentRecord] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_ConsentRecord_PersonId_PurposeCode_DecidedAtUtc] UNIQUE ([PersonId], [PurposeCode], [DecidedAtUtc]),
    CONSTRAINT [CK_ConsentRecord_Decision] CHECK (Decision IN ('Accepted','Withdrawn'))
);
GO
-- (4/63) org.Organization — An Institution: name, status, profile and settings. Owns initiatives and outdoor activities (v4.1: Kind is Institution only).
CREATE TABLE [org].[Organization] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Organization_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [Kind] nvarchar(16) NOT NULL,
    [Name] nvarchar(200) NOT NULL,
    [Status] nvarchar(24) NOT NULL CONSTRAINT [DF_Organization_Status] DEFAULT ('Applied'),
    [CountryCode] char(2) NOT NULL,
    [HeadquartersCity] nvarchar(120) NULL,
    [OfficialContactEmail] nvarchar(320) NULL,
    [ProfileJson] nvarchar(max) NULL,
    [SettingsJson] nvarchar(max) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Organization_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_Organization] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Organization_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Organization_Status] CHECK (Status IN ('Applied','Verified','Suspended','Closed')),
    CONSTRAINT [CK_Organization_Kind] CHECK (Kind IN ('Institution')),
    CONSTRAINT [CK_Organization_ProfileJson_IsJson] CHECK ([ProfileJson] IS NULL OR ISJSON([ProfileJson]) = 1),
    CONSTRAINT [CK_Organization_SettingsJson_IsJson] CHECK ([SettingsJson] IS NULL OR ISJSON([SettingsJson]) = 1)
);
GO
-- (5/63) org.OrganizationMember — Which people may act for an Institution (its human Representatives).
CREATE TABLE [org].[OrganizationMember] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [OrganizationId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_OrganizationMember_Status] DEFAULT ('Active'),
    [GrantedByPersonId] bigint NOT NULL,
    [GrantedAtUtc] datetime2(3) NOT NULL,
    [RevokedAtUtc] datetime2(3) NULL,
    [RevokeReason] nvarchar(800) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_OrganizationMember_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_OrganizationMember] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_OrganizationMember_Status] CHECK (Status IN ('Active','Revoked'))
);
GO
-- (6/63) org.VerificationCase — Admin verification of an Institution and its Representative, including "more information" rounds. Kind Coach is legacy history only (v4.1 removed the Coach application queue).
CREATE TABLE [org].[VerificationCase] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_VerificationCase_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [Kind] nvarchar(16) NOT NULL,
    [OrganizationId] bigint NULL,
    [ApplicantPersonId] bigint NOT NULL,
    [Status] nvarchar(24) NOT NULL CONSTRAINT [DF_VerificationCase_Status] DEFAULT ('Submitted'),
    [ClaimJson] nvarchar(max) NOT NULL,
    [EvidenceFileId] bigint NULL,
    [SubmittedAtUtc] datetime2(3) NOT NULL,
    [DecidedByPersonId] bigint NULL,
    [DecidedAtUtc] datetime2(3) NULL,
    [DecisionReason] nvarchar(1000) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_VerificationCase_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [MessagesJson] nvarchar(max) NULL,
    CONSTRAINT [PK_VerificationCase] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_VerificationCase_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_VerificationCase_Status] CHECK (Status IN ('Submitted','MoreInfo','Approved','Rejected','Suspended')),
    CONSTRAINT [CK_VerificationCase_Kind] CHECK (Kind IN ('Institution','Coach')),
    CONSTRAINT [CK_VerificationCase_Subject] CHECK ((Kind = 'Coach' AND OrganizationId IS NULL) OR (Kind = 'Institution' AND OrganizationId IS NOT NULL)),
    CONSTRAINT [CK_VerificationCase_ClaimJson_IsJson] CHECK (ISJSON([ClaimJson]) = 1),
    CONSTRAINT [CK_VerificationCase_MessagesJson_IsJson] CHECK ([MessagesJson] IS NULL OR ISJSON([MessagesJson]) = 1)
);
GO
-- (7/63) org.StaffAppointment — Email invitation, acceptance and removal of Coaches and Supervisors for one initiative, or Supervisors for one outdoor activity. Invitation-only: no self-request.
CREATE TABLE [org].[StaffAppointment] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_StaffAppointment_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [InitiativeId] bigint NULL,
    [ExperienceId] bigint NULL,
    [Role] nvarchar(16) NOT NULL,
    [Status] nvarchar(16) NOT NULL,
    [NormalizedEmail] nvarchar(320) NULL,
    [TokenHash] varbinary(64) NULL,
    [ExpiresAtUtc] datetime2(3) NULL,
    [InvitedByPersonId] bigint NULL,
    [InvitedAtUtc] datetime2(3) NULL,
    [PersonId] bigint NULL,
    [AcceptedAtUtc] datetime2(3) NULL,
    [EndedAtUtc] datetime2(3) NULL,
    [EndReason] nvarchar(800) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_StaffAppointment_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [CanManageCohorts] bit NOT NULL CONSTRAINT [DF_StaffAppointment_CanManageCohorts] DEFAULT (0),
    CONSTRAINT [PK_StaffAppointment] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_StaffAppointment_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_StaffAppointment_Scope] CHECK ((InitiativeId IS NOT NULL AND ExperienceId IS NULL) OR (InitiativeId IS NULL AND ExperienceId IS NOT NULL)),
    CONSTRAINT [CK_StaffAppointment_Role] CHECK (Role IN ('Supervisor','Coach') AND (ExperienceId IS NULL OR Role = 'Supervisor')),
    CONSTRAINT [CK_StaffAppointment_Status] CHECK (Status IN ('Pending','Active','Declined','Expired','Cancelled','Revoked')),
    CONSTRAINT [CK_StaffAppointment_Invited] CHECK (NormalizedEmail IS NOT NULL AND TokenHash IS NOT NULL AND ExpiresAtUtc IS NOT NULL AND InvitedByPersonId IS NOT NULL AND InvitedAtUtc IS NOT NULL)
);
GO
-- (8/63) personal.IndividualProfile — The personal (Individual) workspace and journey: onboarding stage, Journey Level, goal, versioned setup answers, preferences, Shield settings.
CREATE TABLE [personal].[IndividualProfile] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PersonId] bigint NOT NULL,
    [OnboardingStage] nvarchar(24) NOT NULL CONSTRAINT [DF_IndividualProfile_OnboardingStage] DEFAULT ('Started'),
    [GoalCode] nvarchar(64) NULL,
    [SetupAnswersJson] nvarchar(max) NULL,
    [SetupAnswersVersion] int NULL,
    [PreferencesJson] nvarchar(max) NULL,
    [PreferredTimeZone] nvarchar(80) NOT NULL,
    [LastAssessmentAttemptId] bigint NULL,
    [JourneyStartedAtUtc] datetime2(3) NULL,
    [OnboardingCompletedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_IndividualProfile_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [ShieldSettingsJson] nvarchar(max) NULL,
    [JourneyLevel] int NOT NULL CONSTRAINT [DF_IndividualProfile_JourneyLevel] DEFAULT (1),
    CONSTRAINT [PK_IndividualProfile] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_IndividualProfile_PersonId] UNIQUE ([PersonId]),
    CONSTRAINT [CK_IndividualProfile_Stage] CHECK (OnboardingStage IN ('Started','QuickSetup','Story','Home','Activated','TourDone','Introduced','Setup','Baselines','Results','Preview')),
    CONSTRAINT [CK_IndividualProfile_JourneyLevel] CHECK (JourneyLevel >= 1),
    CONSTRAINT [CK_IndividualProfile_SetupAnswers] CHECK ((SetupAnswersJson IS NULL AND SetupAnswersVersion IS NULL) OR (SetupAnswersJson IS NOT NULL AND SetupAnswersVersion IS NOT NULL AND SetupAnswersVersion >= 1 AND LEFT(LTRIM(SetupAnswersJson), 1) = N'{')),
    CONSTRAINT [CK_IndividualProfile_SetupAnswersJson_IsJson] CHECK ([SetupAnswersJson] IS NULL OR ISJSON([SetupAnswersJson]) = 1),
    CONSTRAINT [CK_IndividualProfile_PreferencesJson_IsJson] CHECK ([PreferencesJson] IS NULL OR ISJSON([PreferencesJson]) = 1),
    CONSTRAINT [CK_IndividualProfile_ShieldSettingsJson_IsJson] CHECK ([ShieldSettingsJson] IS NULL OR ISJSON([ShieldSettingsJson]) = 1)
);
GO
-- (9/63) lab.InstrumentVersion — The four optional Lab assessments (Digital Habits, Sustained Attention, Inhibitory Control, Depth Challenge) with their scoring version.
CREATE TABLE [lab].[InstrumentVersion] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [InstrumentCode] nvarchar(32) NOT NULL,
    [VersionNo] int NOT NULL,
    [Title] nvarchar(160) NOT NULL,
    [ContentRef] nvarchar(300) NOT NULL,
    [ContentJson] nvarchar(max) NULL,
    [ProtocolVersion] nvarchar(64) NOT NULL,
    [ScoringVersion] nvarchar(64) NOT NULL,
    [ComparabilityGroup] nvarchar(64) NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_InstrumentVersion_Status] DEFAULT ('Draft'),
    [PublishedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_InstrumentVersion_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_InstrumentVersion] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_InstrumentVersion_InstrumentCode_VersionNo] UNIQUE ([InstrumentCode], [VersionNo]),
    CONSTRAINT [CK_InstrumentVersion_Instrument] CHECK (InstrumentCode IN ('DigitalHabits','SustainedAttention','InhibitoryControl','DepthChallenge')),
    CONSTRAINT [CK_InstrumentVersion_Status] CHECK (Status IN ('Draft','Published','Retired')),
    CONSTRAINT [CK_InstrumentVersion_ContentJson_IsJson] CHECK ([ContentJson] IS NULL OR ISJSON([ContentJson]) = 1)
);
GO
-- (10/63) lab.AssessmentAttempt — One optional Lab attempt: kind (Baseline = first official attempt, Official = historical weekly-window attempt, Practice), progress, responses and score. Never required for plan activation; a missing result is unknown, not zero.
CREATE TABLE [lab].[AssessmentAttempt] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_AssessmentAttempt_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [PersonId] bigint NOT NULL,
    [InstrumentVersionId] bigint NOT NULL,
    [InstrumentCode] nvarchar(32) NOT NULL,
    [Kind] nvarchar(16) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_AssessmentAttempt_Status] DEFAULT ('Started'),
    [StartedAtUtc] datetime2(3) NOT NULL,
    [LastSavedAtUtc] datetime2(3) NULL,
    [FinishedAtUtc] datetime2(3) NULL,
    [ValidityCode] nvarchar(40) NULL,
    [AccessibilityMode] nvarchar(40) NULL,
    [IsLate] bit NOT NULL CONSTRAINT [DF_AssessmentAttempt_IsLate] DEFAULT (0),
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_AssessmentAttempt_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [WindowKey] nvarchar(40) NULL,
    [ScoringVersion] nvarchar(64) NULL,
    [PrimaryScore] decimal(12,4) NULL,
    [ScoresJson] nvarchar(max) NULL,
    [ResponsesJson] nvarchar(max) NULL,
    CONSTRAINT [PK_AssessmentAttempt] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_AssessmentAttempt_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_AssessmentAttempt_Kind] CHECK (Kind IN ('Baseline','Official','Practice')),
    CONSTRAINT [CK_AssessmentAttempt_Status] CHECK (Status IN ('Started','Paused','Submitted','Valid','Invalid','Abandoned')),
    CONSTRAINT [CK_AssessmentAttempt_Window] CHECK ((Kind = 'Official' AND WindowKey IS NOT NULL) OR (Kind <> 'Official' AND WindowKey IS NULL)),
    CONSTRAINT [CK_AssessmentAttempt_ScoresJson_IsJson] CHECK ([ScoresJson] IS NULL OR ISJSON([ScoresJson]) = 1),
    CONSTRAINT [CK_AssessmentAttempt_ResponsesJson_IsJson] CHECK ([ResponsesJson] IS NULL OR ISJSON([ResponsesJson]) = 1)
);
GO
-- (11/63) recovery.RecoveryCycle — A recovery cycle (about 28 days): Preview → Active → Review → Ended. Activation needs no Lab result.
CREATE TABLE [recovery].[RecoveryCycle] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_RecoveryCycle_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [PersonId] bigint NOT NULL,
    [CycleNo] int NOT NULL,
    [Kind] nvarchar(16) NOT NULL CONSTRAINT [DF_RecoveryCycle_Kind] DEFAULT ('Standard'),
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_RecoveryCycle_Status] DEFAULT ('Draft'),
    [PolicyVersion] nvarchar(64) NOT NULL,
    [TimeZoneId] nvarchar(80) NOT NULL,
    [StartLocalDate] date NULL,
    [EndLocalDate] date NULL,
    [ActivatedAtUtc] datetime2(3) NULL,
    [EndedAtUtc] datetime2(3) NULL,
    [ReviewedAtUtc] datetime2(3) NULL,
    [NextStepCode] nvarchar(24) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_RecoveryCycle_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    CONSTRAINT [PK_RecoveryCycle] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_RecoveryCycle_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [UQ_RecoveryCycle_PersonId_CycleNo] UNIQUE ([PersonId], [CycleNo]),
    CONSTRAINT [CK_RecoveryCycle_Kind] CHECK (Kind IN ('Standard','Maintenance')),
    CONSTRAINT [CK_RecoveryCycle_Status] CHECK (Status IN ('Draft','Preview','Active','ReviewDue','Paused','Ended','Reviewed','Cancelled')),
    CONSTRAINT [CK_RecoveryCycle_Activated] CHECK (Status IN ('Draft','Preview','Cancelled') OR ActivatedAtUtc IS NOT NULL)
);
GO
-- (12/63) recovery.PlanRevision — The plan and each adjustment of it (Draft → Accepted → Superseded). The preliminary Week 1 plan is a Draft; only the person's explicit activation accepts it.
CREATE TABLE [recovery].[PlanRevision] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [CycleId] bigint NOT NULL,
    [RevisionNo] int NOT NULL,
    [ChangeKind] nvarchar(24) NOT NULL,
    [GoalCode] nvarchar(64) NOT NULL,
    [PolicyVersion] nvarchar(64) NOT NULL,
    [EffectiveFromLocalDate] date NOT NULL,
    [Reason] nvarchar(500) NOT NULL,
    [PlanJson] nvarchar(max) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_PlanRevision_Status] DEFAULT ('Draft'),
    [AcceptedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_PlanRevision_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_PlanRevision] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_PlanRevision_CycleId_RevisionNo] UNIQUE ([CycleId], [RevisionNo]),
    CONSTRAINT [CK_PlanRevision_ChangeKind] CHECK (ChangeKind IN ('Initial','Preference','Schedule','Load','Goal','WeeklyReview','Return')),
    CONSTRAINT [CK_PlanRevision_Status] CHECK (Status IN ('Draft','Accepted','Superseded')),
    CONSTRAINT [CK_PlanRevision_Accepted] CHECK ((Status = 'Draft' AND AcceptedAtUtc IS NULL) OR (Status IN ('Accepted','Superseded') AND AcceptedAtUtc IS NOT NULL)),
    CONSTRAINT [CK_PlanRevision_PlanJson_IsJson] CHECK (ISJSON([PlanJson]) = 1)
);
GO
-- (13/63) recovery.ScheduledAction — A dated, measurable action of the plan (a practice or an offline routine) and whether it was done.
CREATE TABLE [recovery].[ScheduledAction] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [CycleId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [PlanRevisionId] bigint NOT NULL,
    [ActionKind] nvarchar(16) NOT NULL,
    [PracticeVersionId] bigint NULL,
    [RoutineId] bigint NULL,
    [LocalDate] date NOT NULL,
    [IsOptional] bit NOT NULL CONSTRAINT [DF_ScheduledAction_IsOptional] DEFAULT (0),
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_ScheduledAction_Status] DEFAULT ('Due'),
    [CompletedAttemptId] bigint NULL,
    [RescheduledToActionId] bigint NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ScheduledAction_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_ScheduledAction] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_ScheduledAction_Kind] CHECK (ActionKind IN ('Practice','Routine','WeeklyReview','Protection')),
    CONSTRAINT [CK_ScheduledAction_Status] CHECK (Status IN ('Due','Completed','Missed','Rescheduled','Cancelled','Excluded'))
);
GO
-- (14/63) recovery.WeeklyReview — The weekly review decision (and the self-reported phone minutes).
CREATE TABLE [recovery].[WeeklyReview] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [CycleId] bigint NOT NULL,
    [WeekNo] tinyint NOT NULL,
    [ResultingRevisionId] bigint NULL,
    [ManageabilityCode] nvarchar(40) NULL,
    [FitCode] nvarchar(40) NULL,
    [ReportedPhoneMinutesPerDay] smallint NULL,
    [DecisionCode] nvarchar(24) NOT NULL,
    [ReviewedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_WeeklyReview_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_WeeklyReview] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_WeeklyReview_CycleId_WeekNo] UNIQUE ([CycleId], [WeekNo]),
    CONSTRAINT [CK_WeeklyReview_Decision] CHECK (DecisionCode IN ('AcceptNext','KeepPace','Adjust','AutoContinued'))
);
GO
-- (15/63) activity.PracticeDefinition — The catalog of practices (code, type, title, status). Content lives in PracticeVersion.
CREATE TABLE [activity].[PracticeDefinition] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [Code] nvarchar(64) NOT NULL,
    [PracticeType] nvarchar(32) NOT NULL,
    [Title] nvarchar(160) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_PracticeDefinition_Status] DEFAULT ('Draft'),
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_PracticeDefinition_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_PracticeDefinition] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_PracticeDefinition_Code] UNIQUE ([Code]),
    CONSTRAINT [CK_PracticeDefinition_Type] CHECK (PracticeType IN ('DepthPractice','ListeningRecall','PracticalMicroChallenge','ProtectedWork')),
    CONSTRAINT [CK_PracticeDefinition_Status] CHECK (Status IN ('Draft','Published','Deprecated','Retired'))
);
GO
-- (16/63) activity.PracticeVersion — Immutable content of one version of a practice. Plans, attempts and assignments point at the version they used, so the original content can always be re-opened (audit B1; provisional owner assumption restored in the submission).
CREATE TABLE [activity].[PracticeVersion] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [DefinitionId] bigint NOT NULL,
    [VersionNo] int NOT NULL,
    [ContentRef] nvarchar(300) NOT NULL,
    [ContentJson] nvarchar(max) NULL,
    [DifficultyTier] smallint NOT NULL,
    [EstimatedMinutes] smallint NULL,
    [EvidenceTier] nvarchar(24) NOT NULL,
    [ValidationVersion] nvarchar(64) NOT NULL,
    [RulesJson] nvarchar(max) NULL,
    [PublishedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_PracticeVersion_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_PracticeVersion] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_PracticeVersion_DefinitionId_VersionNo] UNIQUE ([DefinitionId], [VersionNo]),
    CONSTRAINT [CK_PracticeVersion_Evidence] CHECK (EvidenceTier IN ('SystemScored','BrowserObserved','SelfReported','Reviewed')),
    CONSTRAINT [CK_PracticeVersion_ContentJson_IsJson] CHECK ([ContentJson] IS NULL OR ISJSON([ContentJson]) = 1),
    CONSTRAINT [CK_PracticeVersion_RulesJson_IsJson] CHECK ([RulesJson] IS NULL OR ISJSON([RulesJson]) = 1)
);
GO
-- (17/63) activity.PracticeAttempt — One run of a practice, with its outcome, score and the resulting tier change.
CREATE TABLE [activity].[PracticeAttempt] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_PracticeAttempt_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [PersonId] bigint NOT NULL,
    [PracticeVersionId] bigint NOT NULL,
    [Source] nvarchar(16) NOT NULL,
    [ScheduledActionId] bigint NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_PracticeAttempt_Status] DEFAULT ('Started'),
    [Valid] bit NULL,
    [OutcomeCode] nvarchar(40) NULL,
    [ScoreValue] decimal(9,4) NULL,
    [StartedAtUtc] datetime2(3) NOT NULL,
    [EndedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_PracticeAttempt_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [Title] nvarchar(160) NULL,
    [ResultingTier] smallint NULL,
    [ProgressionOutcome] nvarchar(12) NULL,
    CONSTRAINT [PK_PracticeAttempt] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_PracticeAttempt_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_PracticeAttempt_Source] CHECK (Source IN ('Plan','OnDemand','Assignment')),
    CONSTRAINT [CK_PracticeAttempt_Status] CHECK (Status IN ('Started','Paused','Submitted','Completed','Invalid','Cancelled')),
    CONSTRAINT [CK_PracticeAttempt_Progression] CHECK (ProgressionOutcome IS NULL OR ProgressionOutcome IN ('Advanced','Stayed','Regressed'))
);
GO
-- (18/63) activity.OfflineRoutine — A routine the person wants to keep away from the screen.
CREATE TABLE [activity].[OfflineRoutine] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PersonId] bigint NOT NULL,
    [Title] nvarchar(160) NOT NULL,
    [Hint] nvarchar(300) NULL,
    [ScheduleRuleJson] nvarchar(400) NULL,
    [IsInitialCommitment] bit NOT NULL CONSTRAINT [DF_OfflineRoutine_IsInitialCommitment] DEFAULT (0),
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_OfflineRoutine_Status] DEFAULT ('Active'),
    [ArchivedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_OfflineRoutine_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_OfflineRoutine] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_OfflineRoutine_Status] CHECK (Status IN ('Active','Paused','Archived')),
    CONSTRAINT [CK_OfflineRoutine_ScheduleRuleJson_IsJson] CHECK ([ScheduleRuleJson] IS NULL OR ISJSON([ScheduleRuleJson]) = 1)
);
GO
-- (19/63) activity.RoutineCheckIn — Done / Skipped for a routine on one local date.
CREATE TABLE [activity].[RoutineCheckIn] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [RoutineId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [LocalDate] date NOT NULL,
    [State] nvarchar(16) NOT NULL,
    [RecordedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_RoutineCheckIn_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_RoutineCheckIn] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_RoutineCheckIn_RoutineId_LocalDate] UNIQUE ([RoutineId], [LocalDate]),
    CONSTRAINT [CK_RoutineCheckIn_State] CHECK (State IN ('Done','Skipped'))
);
GO
-- (20/63) shield.ExtensionInstallation — A browser extension explicitly paired to a person.
CREATE TABLE [shield].[ExtensionInstallation] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PersonId] bigint NOT NULL,
    [InstallationPublicId] uniqueidentifier NOT NULL,
    [BrowserCode] nvarchar(40) NOT NULL,
    [ExtensionVersion] nvarchar(40) NOT NULL,
    [SyncKeyHash] varbinary(64) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_ExtensionInstallation_Status] DEFAULT ('Connected'),
    [PairedAtUtc] datetime2(3) NOT NULL,
    [LastSeenAtUtc] datetime2(3) NULL,
    [RevokedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ExtensionInstallation_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_ExtensionInstallation] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_ExtensionInstallation_InstallationPublicId] UNIQUE ([InstallationPublicId]),
    CONSTRAINT [CK_ExtensionInstallation_Status] CHECK (Status IN ('Connected','Disconnected','Revoked'))
);
GO
-- (21/63) shield.ProtectionSession — A timed website-protection session.
CREATE TABLE [shield].[ProtectionSession] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_ProtectionSession_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [PersonId] bigint NOT NULL,
    [InstallationId] bigint NOT NULL,
    [DomainCodesJson] nvarchar(1000) NOT NULL,
    [LockMode] nvarchar(16) NOT NULL CONSTRAINT [DF_ProtectionSession_LockMode] DEFAULT ('Standard'),
    [StartedAtUtc] datetime2(3) NOT NULL,
    [EndsAtUtc] datetime2(3) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_ProtectionSession_Status] DEFAULT ('Requested'),
    [FailureCode] nvarchar(40) NULL,
    [EndedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ProtectionSession_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_ProtectionSession] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_ProtectionSession_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_ProtectionSession_Status] CHECK (Status IN ('Requested','Active','Expired','Failed','Disconnected','Cancelled')),
    CONSTRAINT [CK_ProtectionSession_LockMode] CHECK (LockMode IN ('Standard','Locked')),
    CONSTRAINT [CK_ProtectionSession_DomainCodesJson_IsJson] CHECK (ISJSON([DomainCodesJson]) = 1)
);
GO
-- (22/63) shield.BrowserUsagePeriod — One batch of browser-usage facts from the extension for one local day, with per-site-family seconds.
CREATE TABLE [shield].[BrowserUsagePeriod] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PersonId] bigint NOT NULL,
    [InstallationId] bigint NOT NULL,
    [LocalDate] date NOT NULL,
    [TimeZoneId] nvarchar(80) NOT NULL,
    [ObservedSeconds] int NOT NULL,
    [CoverageSeconds] int NOT NULL,
    [SequenceNo] bigint NOT NULL,
    [ReceivedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_BrowserUsagePeriod_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [DomainsJson] nvarchar(max) NULL,
    CONSTRAINT [PK_BrowserUsagePeriod] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_BrowserUsagePeriod_InstallationId_SequenceNo] UNIQUE ([InstallationId], [SequenceNo]),
    CONSTRAINT [CK_BrowserUsagePeriod_Seconds] CHECK (ObservedSeconds >= 0 AND CoverageSeconds >= 0 AND ObservedSeconds <= 86400 AND CoverageSeconds <= 86400),
    CONSTRAINT [CK_BrowserUsagePeriod_DomainsJson_IsJson] CHECK ([DomainsJson] IS NULL OR ISJSON([DomainsJson]) = 1)
);
GO
-- (23/63) institution.Initiative — The initiative itself: owner organization, lifecycle status, current revision pointer, Builder draft and cancellation.
CREATE TABLE [institution].[Initiative] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Initiative_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [InstitutionId] bigint NOT NULL,
    [Status] nvarchar(24) NOT NULL CONSTRAINT [DF_Initiative_Status] DEFAULT ('Draft'),
    [CurrentRevisionId] bigint NULL,
    [DraftJson] nvarchar(max) NULL,
    [DraftLastSavedStage] tinyint NULL,
    [DraftUpdatedAtUtc] datetime2(3) NULL,
    [FirstPublishedAtUtc] datetime2(3) NULL,
    [CompletedAtUtc] datetime2(3) NULL,
    [CancelledAtUtc] datetime2(3) NULL,
    [CancellationReason] nvarchar(800) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Initiative_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    CONSTRAINT [PK_Initiative] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Initiative_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Initiative_Status] CHECK (Status IN ('Draft','Published','RegistrationClosed','Suspended','Completed','Cancelled','Archived')),
    CONSTRAINT [CK_Initiative_Published] CHECK (Status IN ('Draft','Cancelled','Archived') OR CurrentRevisionId IS NOT NULL),
    CONSTRAINT [CK_Initiative_DraftJson_IsJson] CHECK ([DraftJson] IS NULL OR ISJSON([DraftJson]) = 1)
);
GO
-- (24/63) institution.InitiativeRevision — Immutable published terms of an initiative (capacity, dates, cost, audience, form). An edit with a reason creates a new row; applications point at the revision they applied on.
CREATE TABLE [institution].[InitiativeRevision] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [InitiativeId] bigint NOT NULL,
    [RevisionNo] int NOT NULL,
    [ChangeKind] nvarchar(16) NOT NULL,
    [ChangeReason] nvarchar(800) NULL,
    [Title] nvarchar(200) NOT NULL,
    [Summary] nvarchar(1200) NOT NULL,
    [TopicCode] nvarchar(64) NOT NULL,
    [OperatingMode] nvarchar(16) NOT NULL,
    [ParticipationMode] nvarchar(16) NOT NULL,
    [AudienceCode] nvarchar(80) NOT NULL,
    [CoverageCode] nvarchar(120) NULL,
    [Capacity] smallint NOT NULL,
    [WaitlistEnabled] bit NOT NULL,
    [OfferHoldHours] smallint NULL,
    [ApplicationOpensAtUtc] datetime2(3) NULL,
    [ApplicationClosesAtUtc] datetime2(3) NULL,
    [TimeZoneId] nvarchar(80) NOT NULL,
    [StartsAtUtc] datetime2(3) NOT NULL,
    [EndsAtUtc] datetime2(3) NOT NULL,
    [CostKind] nvarchar(8) NOT NULL,
    [Price] decimal(19,4) NULL,
    [Currency] char(3) NULL,
    [ConsentNoticeVersion] nvarchar(64) NOT NULL,
    [CompletionPolicyRef] nvarchar(120) NOT NULL,
    [RegistrationFormVersionId] bigint NULL,
    [PublishedSnapshotJson] nvarchar(max) NOT NULL,
    [PublishedByPersonId] bigint NOT NULL,
    [PublishedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_InitiativeRevision_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_InitiativeRevision] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_InitiativeRevision_InitiativeId_RevisionNo] UNIQUE ([InitiativeId], [RevisionNo]),
    CONSTRAINT [CK_InitiativeRevision_ChangeKind] CHECK (ChangeKind IN ('Publish','Reschedule','TermsUpdate')),
    CONSTRAINT [CK_InitiativeRevision_OperatingMode] CHECK (OperatingMode IN ('Awareness','Structured')),
    CONSTRAINT [CK_InitiativeRevision_ParticipationMode] CHECK (ParticipationMode IN ('Online','InPerson','Hybrid')),
    CONSTRAINT [CK_InitiativeRevision_Capacity] CHECK (Capacity BETWEEN 1 AND 135),
    CONSTRAINT [CK_InitiativeRevision_PublishedSnapshotJson_IsJson] CHECK (ISJSON([PublishedSnapshotJson]) = 1)
);
GO
-- (25/63) institution.InitiativeApplication — A person's application to an initiative, its waiting-list offer and its membership, in one row with a status.
CREATE TABLE [institution].[InitiativeApplication] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_InitiativeApplication_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [InitiativeId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [AttemptNo] int NOT NULL,
    [TermsRevisionId] bigint NOT NULL,
    [RegistrationResponseId] bigint NULL,
    [ParticipationMode] nvarchar(16) NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_InitiativeApplication_Status] DEFAULT ('Pending'),
    [SubmittedAtUtc] datetime2(3) NOT NULL,
    [ConsentAtUtc] datetime2(3) NOT NULL,
    [QueuedAtUtc] datetime2(3) NULL,
    [OfferedAtUtc] datetime2(3) NULL,
    [OfferExpiresAtUtc] datetime2(3) NULL,
    [OfferRespondedAtUtc] datetime2(3) NULL,
    [AcceptedAtUtc] datetime2(3) NULL,
    [WithdrawalCutoffAtUtc] datetime2(3) NULL,
    [EndedAtUtc] datetime2(3) NULL,
    [EndReason] nvarchar(32) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_InitiativeApplication_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    CONSTRAINT [PK_InitiativeApplication] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_InitiativeApplication_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [UQ_InitiativeApplication_InitiativeId_PersonId_AttemptNo] UNIQUE ([InitiativeId], [PersonId], [AttemptNo]),
    CONSTRAINT [CK_InitiativeApplication_Status] CHECK (Status IN ('Pending','Queued','Offered','Accepted','Suspended','Rejected','Withdrawn','OfferDeclined','OfferExpired','Removed','Completed','Cancelled','Blocked','BlockLifted'))
);
GO
-- (26/63) coach.CoachProgram — RETIRED (v4.1): historical independent coach programs. Read-only; no new programs. Kept so earlier groups, memberships and completions stay attributable.
CREATE TABLE [coach].[CoachProgram] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_CoachProgram_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [OwnerPersonId] bigint NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_CoachProgram_Status] DEFAULT ('Draft'),
    [DraftJson] nvarchar(max) NULL,
    [DraftUpdatedAtUtc] datetime2(3) NULL,
    [SuspendedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_CoachProgram_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [Title] nvarchar(200) NULL,
    [PublishedJson] nvarchar(max) NULL,
    [PublishedVersionNo] int NULL,
    [PublishedAtUtc] datetime2(3) NULL,
    CONSTRAINT [PK_CoachProgram] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_CoachProgram_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_CoachProgram_Status] CHECK (Status IN ('Draft','Published','Paused','Suspended','Completed','Archived')),
    CONSTRAINT [CK_CoachProgram_DraftJson_IsJson] CHECK ([DraftJson] IS NULL OR ISJSON([DraftJson]) = 1),
    CONSTRAINT [CK_CoachProgram_PublishedJson_IsJson] CHECK ([PublishedJson] IS NULL OR ISJSON([PublishedJson]) = 1)
);
GO
-- (27/63) coach.OperationalGroup — A group under one initiative, with its current coach. ProgramId is legacy history for retired independent programs; new groups need InitiativeId.
CREATE TABLE [coach].[OperationalGroup] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_OperationalGroup_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [InitiativeId] bigint NULL,
    [ProgramId] bigint NULL,
    [Name] nvarchar(160) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_OperationalGroup_Status] DEFAULT ('Open'),
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_OperationalGroup_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [CoachPersonId] bigint NULL,
    [CoachStaffAppointmentId] bigint NULL,
    [CoachAssignedAtUtc] datetime2(3) NULL,
    [Purpose] nvarchar(300) NULL,
    [Description] nvarchar(1000) NULL,
    [Capacity] smallint NULL,
    [RequiresApproval] bit NOT NULL CONSTRAINT [DF_OperationalGroup_RequiresApproval] DEFAULT (0),
    CONSTRAINT [PK_OperationalGroup] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_OperationalGroup_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_OperationalGroup_Parent] CHECK ((InitiativeId IS NOT NULL AND ProgramId IS NULL) OR (InitiativeId IS NULL AND ProgramId IS NOT NULL)),
    CONSTRAINT [CK_OperationalGroup_Status] CHECK (Status IN ('Open','Closed','Archived')),
    CONSTRAINT [CK_OperationalGroup_Capacity] CHECK (Capacity IS NULL OR (Capacity > 0 AND Capacity <= 500))
);
GO
-- (28/63) coach.GroupMembership — Placement in and membership of an initiative group by application. Invited rows are legacy program invitations kept as history.
CREATE TABLE [coach].[GroupMembership] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [GroupId] bigint NOT NULL,
    [ApplicationId] bigint NULL,
    [PersonId] bigint NULL,
    [Status] nvarchar(16) NOT NULL,
    [NormalizedEmail] nvarchar(320) NULL,
    [TokenHash] varbinary(64) NULL,
    [InviteExpiresAtUtc] datetime2(3) NULL,
    [InvitedByPersonId] bigint NULL,
    [StartedAtUtc] datetime2(3) NULL,
    [EndedAtUtc] datetime2(3) NULL,
    [EndReason] nvarchar(24) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_GroupMembership_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    CONSTRAINT [PK_GroupMembership] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_GroupMembership_Status] CHECK (Status IN ('Invited','Pending','Active','Ended','Declined','Expired','Revoked')),
    CONSTRAINT [CK_GroupMembership_Identity] CHECK ((Status = 'Invited' AND PersonId IS NULL AND NormalizedEmail IS NOT NULL AND TokenHash IS NOT NULL) OR (Status IN ('Declined','Expired','Revoked') AND (PersonId IS NOT NULL OR (NormalizedEmail IS NOT NULL AND TokenHash IS NOT NULL))) OR (Status IN ('Pending','Active','Ended') AND PersonId IS NOT NULL))
);
GO
-- (29/63) task.Assignment — A task a coach gives to a group, with its current text and due date.
CREATE TABLE [task].[Assignment] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Assignment_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [GroupId] bigint NOT NULL,
    [AuthorPersonId] bigint NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_Assignment_Status] DEFAULT ('Draft'),
    [CancelledAtUtc] datetime2(3) NULL,
    [CancelReason] nvarchar(800) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Assignment_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [Title] nvarchar(200) NOT NULL,
    [PracticeVersionId] bigint NULL,
    [Instructions] nvarchar(max) NOT NULL,
    [ReviewMode] nvarchar(16) NOT NULL,
    [IsRequired] bit NOT NULL,
    [StartsAtUtc] datetime2(3) NULL,
    [DueAtUtc] datetime2(3) NULL,
    [AllowLate] bit NOT NULL CONSTRAINT [DF_Assignment_AllowLate] DEFAULT (0),
    [RevisionNo] int NOT NULL CONSTRAINT [DF_Assignment_RevisionNo] DEFAULT (1),
    [SubmissionOptionsJson] nvarchar(max) NULL,
    [HistoryJson] nvarchar(max) NULL,
    [AssessmentJson] nvarchar(max) NULL,
    CONSTRAINT [PK_Assignment] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Assignment_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Assignment_Status] CHECK (Status IN ('Draft','Published','Cancelled','Closed')),
    CONSTRAINT [CK_Assignment_ReviewMode] CHECK (ReviewMode IN ('SystemRule','CoachReview')),
    CONSTRAINT [CK_Assignment_SubmissionOptionsJson_IsJson] CHECK ([SubmissionOptionsJson] IS NULL OR ISJSON([SubmissionOptionsJson]) = 1),
    CONSTRAINT [CK_Assignment_HistoryJson_IsJson] CHECK ([HistoryJson] IS NULL OR ISJSON([HistoryJson]) = 1),
    CONSTRAINT [CK_Assignment_AssessmentJson_IsJson] CHECK ([AssessmentJson] IS NULL OR ISJSON([AssessmentJson]) = 1)
);
GO
-- (30/63) task.AssignmentRecipient — One student's copy of an assignment and its progress state.
CREATE TABLE [task].[AssignmentRecipient] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [AssignmentId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_AssignmentRecipient_Status] DEFAULT ('Assigned'),
    [LastAttemptNo] int NOT NULL CONSTRAINT [DF_AssignmentRecipient_LastAttemptNo] DEFAULT (0),
    [AssignedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_AssignmentRecipient_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [AssignedRevisionNo] int NOT NULL CONSTRAINT [DF_AssignmentRecipient_AssignedRevisionNo] DEFAULT (1),
    CONSTRAINT [PK_AssignmentRecipient] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_AssignmentRecipient_AssignmentId_PersonId] UNIQUE ([AssignmentId], [PersonId]),
    CONSTRAINT [CK_AssignmentRecipient_Status] CHECK (Status IN ('Assigned','InProgress','Submitted','NeedsRevision','Approved','Rejected','Cancelled','Expired'))
);
GO
-- (31/63) task.SubmissionAttempt — Each submission and resubmission by a student (text, file or linked practice).
CREATE TABLE [task].[SubmissionAttempt] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [RecipientId] bigint NOT NULL,
    [AttemptNo] int NOT NULL,
    [Body] nvarchar(max) NULL,
    [FileId] bigint NULL,
    [PracticeAttemptId] bigint NULL,
    [SubmittedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_SubmissionAttempt_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [SubmissionMethod] nvarchar(16) NULL,
    [AttachmentsJson] nvarchar(max) NULL,
    [ReceivedByPersonId] bigint NULL,
    [ReceivedAtUtc] datetime2(0) NULL,
    [ReceiptNotes] nvarchar(800) NULL,
    CONSTRAINT [PK_SubmissionAttempt] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_SubmissionAttempt_RecipientId_AttemptNo] UNIQUE ([RecipientId], [AttemptNo]),
    CONSTRAINT [CK_SubmissionAttempt_AttachmentsJson_IsJson] CHECK ([AttachmentsJson] IS NULL OR ISJSON([AttachmentsJson]) = 1)
);
GO
-- (32/63) task.ReviewDecision — A coach's decision on a submission (Approved / NeedsRevision / Rejected) with feedback and an internal note. A correction is a new row that supersedes the old one.
CREATE TABLE [task].[ReviewDecision] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [AttemptId] bigint NOT NULL,
    [SupersedesId] bigint NULL,
    [ReviewerPersonId] bigint NOT NULL,
    [Decision] nvarchar(16) NOT NULL,
    [Feedback] nvarchar(2000) NULL,
    [DecidedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ReviewDecision_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [PrivateNote] nvarchar(max) NULL,
    [Score] decimal(6,2) NULL,
    [RubricScoresJson] nvarchar(max) NULL,
    CONSTRAINT [PK_ReviewDecision] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_ReviewDecision_Decision] CHECK (Decision IN ('Approved','NeedsRevision','Rejected')),
    CONSTRAINT [CK_ReviewDecision_RubricScoresJson_IsJson] CHECK ([RubricScoresJson] IS NULL OR ISJSON([RubricScoresJson]) = 1)
);
GO
-- (33/63) task.OperationalReport — Coach, initiative-supervisor and provider-supervisor reports; coach reports are reviewed and included in a supervisor report.
CREATE TABLE [task].[OperationalReport] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_OperationalReport_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [Kind] nvarchar(24) NOT NULL,
    [GroupId] bigint NULL,
    [InitiativeId] bigint NULL,
    [ExperienceId] bigint NULL,
    [AuthorPersonId] bigint NOT NULL,
    [PeriodStartDate] date NOT NULL,
    [PeriodEndDate] date NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_OperationalReport_Status] DEFAULT ('Draft'),
    [MetricsSnapshotJson] nvarchar(max) NULL,
    [SubmittedAtUtc] datetime2(3) NULL,
    [IncludedInReportId] bigint NULL,
    [ReviewedByPersonId] bigint NULL,
    [ReviewedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_OperationalReport_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [BodyJson] nvarchar(max) NULL,
    [ReviewJson] nvarchar(max) NULL,
    CONSTRAINT [PK_OperationalReport] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_OperationalReport_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_OperationalReport_Kind] CHECK (Kind IN ('Coach','InitiativeSupervisor','ProviderSupervisor')),
    CONSTRAINT [CK_OperationalReport_Scope] CHECK ((Kind = 'Coach' AND GroupId IS NOT NULL AND ExperienceId IS NULL) OR (Kind = 'InitiativeSupervisor' AND InitiativeId IS NOT NULL AND GroupId IS NULL AND ExperienceId IS NULL) OR (Kind = 'ProviderSupervisor' AND ExperienceId IS NOT NULL AND GroupId IS NULL AND InitiativeId IS NULL)),
    CONSTRAINT [CK_OperationalReport_Status] CHECK (Status IN ('Draft','Submitted')),
    CONSTRAINT [CK_OperationalReport_MetricsSnapshotJson_IsJson] CHECK ([MetricsSnapshotJson] IS NULL OR ISJSON([MetricsSnapshotJson]) = 1),
    CONSTRAINT [CK_OperationalReport_BodyJson_IsJson] CHECK ([BodyJson] IS NULL OR ISJSON([BodyJson]) = 1),
    CONSTRAINT [CK_OperationalReport_ReviewJson_IsJson] CHECK ([ReviewJson] IS NULL OR ISJSON([ReviewJson]) = 1)
);
GO
-- (34/63) session.Session — A session (or meeting) of an initiative or an experience, with time, mode, capacity per mode, venue and check-in window.
CREATE TABLE [session].[Session] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Session_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [InitiativeId] bigint NULL,
    [ExperienceId] bigint NULL,
    [Purpose] nvarchar(16) NOT NULL CONSTRAINT [DF_Session_Purpose] DEFAULT ('Session'),
    [Title] nvarchar(200) NOT NULL,
    [Mode] nvarchar(16) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_Session_Status] DEFAULT ('Draft'),
    [TimeZoneId] nvarchar(80) NOT NULL,
    [StartsAtUtc] datetime2(3) NOT NULL,
    [EndsAtUtc] datetime2(3) NOT NULL,
    [AttendanceRequired] bit NOT NULL,
    [OnlineCapacity] int NULL,
    [InPersonCapacity] int NULL,
    [MeetingAudience] nvarchar(16) NULL,
    [MeetingAudiencePersonId] bigint NULL,
    [CancelledAtUtc] datetime2(3) NULL,
    [CancelReason] nvarchar(800) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Session_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [Venue] nvarchar(300) NULL,
    [CheckInBeforeMinutes] smallint NOT NULL,
    [CheckInAfterMinutes] smallint NOT NULL,
    [CompletionRuleRef] nvarchar(120) NULL,
    [Description] nvarchar(2000) NULL,
    [ProtectedLinkRef] nvarchar(2000) NULL,
    [LocationJson] nvarchar(max) NULL,
    [DraftScheduleJson] nvarchar(max) NULL,
    [PublishWithInitiative] bit NOT NULL CONSTRAINT [DF_Session_PublishWithInitiative] DEFAULT (0),
    [HostPersonId] bigint NULL,
    [HostStaffAppointmentId] bigint NULL,
    CONSTRAINT [PK_Session] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Session_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Session_Owner] CHECK ((InitiativeId IS NOT NULL AND ExperienceId IS NULL) OR (InitiativeId IS NULL AND ExperienceId IS NOT NULL)),
    CONSTRAINT [CK_Session_Purpose] CHECK (Purpose IN ('Session','Meeting')),
    CONSTRAINT [CK_Session_Mode] CHECK (Mode IN ('Online','InPerson','Hybrid')),
    CONSTRAINT [CK_Session_Status] CHECK (Status IN ('Draft','Published','Cancelled','Completed')),
    CONSTRAINT [CK_Session_Capacity] CHECK ((OnlineCapacity IS NULL OR OnlineCapacity > 0) AND (InPersonCapacity IS NULL OR InPersonCapacity > 0)),
    CONSTRAINT [CK_Session_LocationJson_IsJson] CHECK ([LocationJson] IS NULL OR ISJSON([LocationJson]) = 1),
    CONSTRAINT [CK_Session_DraftScheduleJson_IsJson] CHECK ([DraftScheduleJson] IS NULL OR ISJSON([DraftScheduleJson]) = 1)
);
GO
-- (35/63) session.SessionDuty — Which supervisors are responsible for a session.
CREATE TABLE [session].[SessionDuty] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [SessionId] bigint NOT NULL,
    [StaffAppointmentId] bigint NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_SessionDuty_Status] DEFAULT ('Active'),
    [AssignedByPersonId] bigint NOT NULL,
    [AssignedAtUtc] datetime2(3) NOT NULL,
    [RevokedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_SessionDuty_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_SessionDuty] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_SessionDuty_Status] CHECK (Status IN ('Active','Revoked'))
);
GO
-- (36/63) session.SessionRegistration — A member's registration to a session and the mode (online or on-site).
CREATE TABLE [session].[SessionRegistration] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_SessionRegistration_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [SessionId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [Mode] nvarchar(16) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_SessionRegistration_Status] DEFAULT ('Pending'),
    [RegistrationResponseId] bigint NULL,
    [CredentialHash] varbinary(32) NULL,
    [RegisteredAtUtc] datetime2(3) NOT NULL,
    [CancelledAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_SessionRegistration_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_SessionRegistration] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_SessionRegistration_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_SessionRegistration_Mode] CHECK (Mode IN ('Online','InPerson')),
    CONSTRAINT [CK_SessionRegistration_Status] CHECK (Status IN ('Pending','Confirmed','Cancelled'))
);
GO
-- (37/63) session.Attendance — What actually happened: Present / Late / Absent / NotRecorded, how it was recorded, and the outcome.
CREATE TABLE [session].[Attendance] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [SessionId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [RegistrationId] bigint NULL,
    [BookingId] bigint NULL,
    [Status] nvarchar(16) NOT NULL,
    [Method] nvarchar(24) NULL,
    [MethodReason] nvarchar(800) NULL,
    [RecordedByPersonId] bigint NOT NULL,
    [RecordedAtUtc] datetime2(3) NOT NULL,
    [OutcomeCode] nvarchar(16) NULL,
    [OutcomeNotes] nvarchar(2000) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Attendance_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    CONSTRAINT [PK_Attendance] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Attendance_SessionId_PersonId] UNIQUE ([SessionId], [PersonId]),
    CONSTRAINT [CK_Attendance_Status] CHECK (Status IN ('Present','Late','Absent','NotRecorded')),
    CONSTRAINT [CK_Attendance_Source] CHECK ((RegistrationId IS NOT NULL AND BookingId IS NULL) OR (RegistrationId IS NULL AND BookingId IS NOT NULL))
);
GO
-- (38/63) session.AbsenceExcuse — A student's excuse for an absence, the supervisor's recommendation and the representative's decision.
CREATE TABLE [session].[AbsenceExcuse] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_AbsenceExcuse_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [AttendanceId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [Reason] nvarchar(1000) NOT NULL,
    [FileId] bigint NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_AbsenceExcuse_Status] DEFAULT ('Submitted'),
    [Recommendation] nvarchar(8) NULL,
    [RecommendationNote] nvarchar(1000) NULL,
    [RecommendedByPersonId] bigint NULL,
    [RecommendedAtUtc] datetime2(3) NULL,
    [DecidedByPersonId] bigint NULL,
    [DecisionReason] nvarchar(1000) NULL,
    [DecidedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_AbsenceExcuse_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    CONSTRAINT [PK_AbsenceExcuse] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_AbsenceExcuse_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [UQ_AbsenceExcuse_AttendanceId] UNIQUE ([AttendanceId]),
    CONSTRAINT [CK_AbsenceExcuse_Status] CHECK (Status IN ('Submitted','MoreInfo','Recommended','Accepted','Rejected','Withdrawn'))
);
GO
-- (39/63) session.Completion — Completion of an initiative, a coach program or a provider camp.
CREATE TABLE [session].[Completion] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Completion_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [Kind] nvarchar(16) NOT NULL,
    [PersonId] bigint NOT NULL,
    [ApplicationId] bigint NULL,
    [ProgramId] bigint NULL,
    [BookingId] bigint NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_Completion_Status] DEFAULT ('Pending'),
    [EvaluatorPersonId] bigint NULL,
    [EvaluatedAtUtc] datetime2(3) NULL,
    [BasisJson] nvarchar(max) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Completion_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_Completion] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Completion_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Completion_Kind] CHECK (Kind IN ('Initiative','Program','Camp')),
    CONSTRAINT [CK_Completion_Status] CHECK (Status IN ('Pending','Completed','NotMet')),
    CONSTRAINT [CK_Completion_Subject] CHECK ((Kind = 'Initiative' AND ApplicationId IS NOT NULL AND ProgramId IS NULL AND BookingId IS NULL) OR (Kind = 'Program' AND ProgramId IS NOT NULL AND ApplicationId IS NULL AND BookingId IS NULL) OR (Kind = 'Camp' AND BookingId IS NOT NULL AND ApplicationId IS NULL AND ProgramId IS NULL)),
    CONSTRAINT [CK_Completion_BasisJson_IsJson] CHECK ([BasisJson] IS NULL OR ISJSON([BasisJson]) = 1)
);
GO
-- (40/63) provider.Experience — An Institution-owned outdoor activity, trip or camp: owning Institution, kind, lifecycle status, current revision pointer, Builder draft and cancellation.
CREATE TABLE [provider].[Experience] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Experience_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [OrganizationId] bigint NOT NULL,
    [Kind] nvarchar(16) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_Experience_Status] DEFAULT ('Draft'),
    [CurrentRevisionId] bigint NULL,
    [DraftJson] nvarchar(max) NULL,
    [DraftLastSavedStage] tinyint NULL,
    [DraftUpdatedAtUtc] datetime2(3) NULL,
    [CancelledAtUtc] datetime2(3) NULL,
    [CancellationReason] nvarchar(800) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Experience_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [InitiativeId] bigint NULL,
    CONSTRAINT [PK_Experience] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Experience_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Experience_Kind] CHECK (Kind IN ('Experience','Camp')),
    CONSTRAINT [CK_Experience_Status] CHECK (Status IN ('Draft','Published','Suspended','Completed','Cancelled','Archived')),
    CONSTRAINT [CK_Experience_Published] CHECK (Status IN ('Draft','Archived','Cancelled') OR CurrentRevisionId IS NOT NULL),
    CONSTRAINT [CK_Experience_DraftJson_IsJson] CHECK ([DraftJson] IS NULL OR ISJSON([DraftJson]) = 1)
);
GO
-- (41/63) provider.ExperienceRevision — Immutable published terms of an experience (place, time, price, capacity, eligibility, forms). An edit creates a new row; a booking records the revision it was made on.
CREATE TABLE [provider].[ExperienceRevision] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [ExperienceId] bigint NOT NULL,
    [RevisionNo] int NOT NULL,
    [Title] nvarchar(200) NOT NULL,
    [Venue] nvarchar(300) NOT NULL,
    [City] nvarchar(120) NULL,
    [TimeZoneId] nvarchar(80) NOT NULL,
    [StartsAtUtc] datetime2(3) NOT NULL,
    [EndsAtUtc] datetime2(3) NOT NULL,
    [BookingOpensAtUtc] datetime2(3) NULL,
    [BookingClosesAtUtc] datetime2(3) NULL,
    [Capacity] int NOT NULL,
    [WaitlistEnabled] bit NOT NULL,
    [OfferHoldHours] smallint NULL,
    [AudienceCode] nvarchar(80) NOT NULL,
    [MinAge] tinyint NULL,
    [MaxAge] tinyint NULL,
    [ConsentNoticeVersion] nvarchar(64) NOT NULL,
    [SafetyRef] nvarchar(300) NOT NULL,
    [CancellationPolicyRef] nvarchar(300) NOT NULL,
    [CostKind] nvarchar(8) NOT NULL,
    [Price] decimal(19,4) NULL,
    [Currency] char(3) NULL,
    [CompletionRuleRef] nvarchar(120) NOT NULL,
    [ParticipantFormVersionId] bigint NULL,
    [ChangeReason] nvarchar(800) NULL,
    [PublishedSnapshotJson] nvarchar(max) NOT NULL,
    [PublishedByPersonId] bigint NOT NULL,
    [PublishedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ExperienceRevision_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RequiresApproval] bit NOT NULL CONSTRAINT [DF_ExperienceRevision_RequiresApproval] DEFAULT (0),
    CONSTRAINT [PK_ExperienceRevision] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_ExperienceRevision_ExperienceId_RevisionNo] UNIQUE ([ExperienceId], [RevisionNo]),
    CONSTRAINT [CK_ExperienceRevision_Capacity] CHECK (Capacity > 0),
    CONSTRAINT [CK_ExperienceRevision_PublishedSnapshotJson_IsJson] CHECK (ISJSON([PublishedSnapshotJson]) = 1)
);
GO
-- (42/63) provider.ExperienceBooking — A person's booking, waiting-list offer and confirmation for an experience, in one row with a status.
CREATE TABLE [provider].[ExperienceBooking] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_ExperienceBooking_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [ExperienceId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [RevisionId] bigint NOT NULL,
    [Status] nvarchar(16) NOT NULL,
    [Mode] nvarchar(16) NULL,
    [ConsentAtUtc] datetime2(3) NOT NULL,
    [ParticipantResponseId] bigint NULL,
    [QueuedAtUtc] datetime2(3) NULL,
    [OfferedAtUtc] datetime2(3) NULL,
    [OfferExpiresAtUtc] datetime2(3) NULL,
    [OfferRespondedAtUtc] datetime2(3) NULL,
    [ConfirmedAtUtc] datetime2(3) NULL,
    [CancelledAtUtc] datetime2(3) NULL,
    [CancelReason] nvarchar(800) NULL,
    [CredentialHash] varbinary(32) NULL,
    [BookedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ExperienceBooking_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [CohortId] bigint NULL,
    CONSTRAINT [PK_ExperienceBooking] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_ExperienceBooking_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_ExperienceBooking_Status] CHECK (Status IN ('Pending','Queued','Offered','Confirmed','Cancelled','OfferDeclined','OfferExpired','Rejected'))
);
GO
-- (43/63) provider.ProviderCohort — A cohort (group) of confirmed bookings under one supervisor.
CREATE TABLE [provider].[ProviderCohort] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [ExperienceId] bigint NOT NULL,
    [SupervisorAppointmentId] bigint NOT NULL,
    [Name] nvarchar(160) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_ProviderCohort_Status] DEFAULT ('Active'),
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ProviderCohort_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [Description] nvarchar(500) NULL,
    [Capacity] smallint NULL,
    [JoinTokenHash] varbinary(64) NULL,
    CONSTRAINT [PK_ProviderCohort] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_ProviderCohort_Status] CHECK (Status IN ('Active','Closed')),
    CONSTRAINT [CK_ProviderCohort_Capacity] CHECK (Capacity IS NULL OR (Capacity > 0 AND Capacity <= 500))
);
GO
-- (44/63) provider.ProviderIncident — A safety incident reported by provider staff and its resolution.
CREATE TABLE [provider].[ProviderIncident] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_ProviderIncident_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [ExperienceId] bigint NOT NULL,
    [SessionId] bigint NULL,
    [BookingId] bigint NULL,
    [ReportedByPersonId] bigint NOT NULL,
    [Summary] nvarchar(2000) NOT NULL,
    [FileId] bigint NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_ProviderIncident_Status] DEFAULT ('Open'),
    [OccurredAtUtc] datetime2(3) NOT NULL,
    [ResolutionNote] nvarchar(2000) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ProviderIncident_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_ProviderIncident] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_ProviderIncident_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_ProviderIncident_Status] CHECK (Status IN ('Open','Reviewed','Closed'))
);
GO
-- (45/63) forms.Form — A registration form, survey or competition owned by an initiative or an experience.
CREATE TABLE [forms].[Form] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Form_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [InitiativeId] bigint NULL,
    [ExperienceId] bigint NULL,
    [Purpose] nvarchar(16) NOT NULL,
    [Title] nvarchar(200) NOT NULL,
    [Status] nvarchar(24) NOT NULL CONSTRAINT [DF_Form_Status] DEFAULT ('Draft'),
    [CurrentVersionId] bigint NULL,
    [DraftJson] nvarchar(max) NULL,
    [ResultsPublishedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Form_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    CONSTRAINT [PK_Form] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Form_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Form_Owner] CHECK ((InitiativeId IS NOT NULL AND ExperienceId IS NULL) OR (InitiativeId IS NULL AND ExperienceId IS NOT NULL)),
    CONSTRAINT [CK_Form_Purpose] CHECK (Purpose IN ('Registration','Survey','Quiz','Feedback','Competition')),
    CONSTRAINT [CK_Form_Status] CHECK (Status IN ('Draft','Published','Closed','ResultsPublished','Archived')),
    CONSTRAINT [CK_Form_Published] CHECK (Status IN ('Draft','Archived') OR CurrentVersionId IS NOT NULL),
    CONSTRAINT [CK_Form_DraftJson_IsJson] CHECK ([DraftJson] IS NULL OR ISJSON([DraftJson]) = 1)
);
GO
-- (46/63) forms.FormVersion — A published, immutable version of a form. Responses point at the version they answered.
CREATE TABLE [forms].[FormVersion] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [FormId] bigint NOT NULL,
    [VersionNo] int NOT NULL,
    [ConsentNoticeVersion] nvarchar(64) NOT NULL,
    [OpensAtUtc] datetime2(3) NOT NULL,
    [ClosesAtUtc] datetime2(3) NOT NULL,
    [AllowMultipleResponses] bit NOT NULL CONSTRAINT [DF_FormVersion_AllowMultipleResponses] DEFAULT (0),
    [RulesText] nvarchar(max) NULL,
    [EntryPolicyJson] nvarchar(max) NULL,
    [PublishedByPersonId] bigint NOT NULL,
    [PublishedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_FormVersion_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [DefinitionJson] nvarchar(max) NOT NULL,
    CONSTRAINT [PK_FormVersion] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_FormVersion_FormId_VersionNo] UNIQUE ([FormId], [VersionNo]),
    CONSTRAINT [CK_FormVersion_EntryPolicyJson_IsJson] CHECK ([EntryPolicyJson] IS NULL OR ISJSON([EntryPolicyJson]) = 1),
    CONSTRAINT [CK_FormVersion_DefinitionJson_IsJson] CHECK (ISJSON([DefinitionJson]) = 1)
);
GO
-- (47/63) forms.FormResponse — One person's response (or competition entry) to a form version, with all answers.
CREATE TABLE [forms].[FormResponse] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_FormResponse_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [FormVersionId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [ResponseNo] int NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_FormResponse_Status] DEFAULT ('Draft'),
    [ConsentAtUtc] datetime2(3) NULL,
    [SubmittedAtUtc] datetime2(3) NULL,
    [WithdrawnAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_FormResponse_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [AnswersJson] nvarchar(max) NULL,
    CONSTRAINT [PK_FormResponse] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_FormResponse_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [UQ_FormResponse_FormVersionId_PersonId_ResponseNo] UNIQUE ([FormVersionId], [PersonId], [ResponseNo]),
    CONSTRAINT [CK_FormResponse_Status] CHECK (Status IN ('Draft','Submitted','Withdrawn')),
    CONSTRAINT [CK_FormResponse_AnswersJson_IsJson] CHECK ([AnswersJson] IS NULL OR ISJSON([AnswersJson]) = 1)
);
GO
-- (48/63) forms.CompetitionJudgment — A judge's decision and criterion scores for one competition entry.
CREATE TABLE [forms].[CompetitionJudgment] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [ResponseId] bigint NOT NULL,
    [JudgePersonId] bigint NOT NULL,
    [Decision] nvarchar(16) NOT NULL,
    [Feedback] nvarchar(2000) NULL,
    [DecidedAtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_CompetitionJudgment_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [ScoresJson] nvarchar(max) NOT NULL,
    CONSTRAINT [PK_CompetitionJudgment] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_CompetitionJudgment_ResponseId_JudgePersonId] UNIQUE ([ResponseId], [JudgePersonId]),
    CONSTRAINT [CK_CompetitionJudgment_Decision] CHECK (Decision IN ('Scored','Disqualified','Abstained')),
    CONSTRAINT [CK_CompetitionJudgment_ScoresJson_IsJson] CHECK (ISJSON([ScoresJson]) = 1)
);
GO
-- (49/63) community.Post — A community post.
CREATE TABLE [community].[Post] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Post_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [AuthorPersonId] bigint NOT NULL,
    [TopicCode] nvarchar(40) NULL,
    [Body] nvarchar(max) NOT NULL,
    [ImageFileId] bigint NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_Post_Status] DEFAULT ('Draft'),
    [PublishedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Post_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [SharedAchievementJson] nvarchar(1000) NULL,
    CONSTRAINT [PK_Post] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Post_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_Post_Status] CHECK (Status IN ('Draft','Published','Hidden','Removed')),
    CONSTRAINT [CK_Post_SharedAchievementJson_IsJson] CHECK ([SharedAchievementJson] IS NULL OR ISJSON([SharedAchievementJson]) = 1)
);
GO
-- (50/63) community.Comment — A comment under a post.
CREATE TABLE [community].[Comment] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PostId] bigint NOT NULL,
    [AuthorPersonId] bigint NOT NULL,
    [Body] nvarchar(2000) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_Comment_Status] DEFAULT ('Published'),
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Comment_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_Comment] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_Comment_Status] CHECK (Status IN ('Published','Hidden','Removed'))
);
GO
-- (51/63) community.PostInteraction — A reaction or a bookmark of one person on one post.
CREATE TABLE [community].[PostInteraction] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PostId] bigint NOT NULL,
    [PersonId] bigint NOT NULL,
    [ReactionCode] nvarchar(24) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_PostInteraction_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [Kind] nvarchar(12) NOT NULL CONSTRAINT [DF_PostInteraction_Kind] DEFAULT ('Reaction'),
    CONSTRAINT [PK_PostInteraction] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_PostInteraction_PostId_PersonId_Kind_ReactionCode] UNIQUE ([PostId], [PersonId], [Kind], [ReactionCode]),
    CONSTRAINT [CK_PostInteraction_Kind] CHECK (Kind IN ('Reaction','Bookmark')),
    CONSTRAINT [CK_PostInteraction_Code] CHECK ((Kind = 'Reaction' AND ReactionCode IS NOT NULL) OR (Kind = 'Bookmark' AND ReactionCode IS NULL))
);
GO
-- (52/63) community.ContentReport — A report of a post or comment, and the moderator's resolution. Hide/restore actions without a report are recorded in AuditEvent.
CREATE TABLE [community].[ContentReport] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PostId] bigint NULL,
    [CommentId] bigint NULL,
    [ReporterPersonId] bigint NOT NULL,
    [ReasonCode] nvarchar(40) NOT NULL,
    [Details] nvarchar(1000) NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_ContentReport_Status] DEFAULT ('Submitted'),
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ContentReport_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    [ResolvedByPersonId] bigint NULL,
    [Resolution] nvarchar(16) NULL,
    [ResolutionReason] nvarchar(1000) NULL,
    [ResolvedAtUtc] datetime2(3) NULL,
    CONSTRAINT [PK_ContentReport] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_ContentReport_Target] CHECK ((PostId IS NOT NULL AND CommentId IS NULL) OR (PostId IS NULL AND CommentId IS NOT NULL)),
    CONSTRAINT [CK_ContentReport_Status] CHECK (Status IN ('Submitted','Reviewing','Resolved')),
    CONSTRAINT [CK_ContentReport_Resolution] CHECK (Resolution IN ('Hide','Remove','Restore','Dismiss'))
);
GO
-- (53/63) partnership.PartnershipLink — A link between an initiative and a coach program or provider experience, without moving ownership.
CREATE TABLE [partnership].[PartnershipLink] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_PartnershipLink_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [InitiativeId] bigint NOT NULL,
    [ProgramId] bigint NULL,
    [ExperienceId] bigint NULL,
    [Purpose] nvarchar(800) NULL,
    [DataSharingScopeJson] nvarchar(max) NULL,
    [StartsOnLocalDate] date NULL,
    [EndsOnLocalDate] date NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_PartnershipLink_Status] DEFAULT ('Requested'),
    [RequestedByPersonId] bigint NOT NULL,
    [RespondedByPersonId] bigint NULL,
    [RespondedAtUtc] datetime2(3) NULL,
    [EndedAtUtc] datetime2(3) NULL,
    [EndedByPersonId] bigint NULL,
    [EndReason] nvarchar(800) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_PartnershipLink_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_PartnershipLink] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_PartnershipLink_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [CK_PartnershipLink_Target] CHECK ((ProgramId IS NOT NULL AND ExperienceId IS NULL) OR (ProgramId IS NULL AND ExperienceId IS NOT NULL)),
    CONSTRAINT [CK_PartnershipLink_Status] CHECK (Status IN ('Requested','Accepted','Declined','Ended')),
    CONSTRAINT [CK_PartnershipLink_Scope] CHECK (DataSharingScopeJson IS NULL OR ISJSON(DataSharingScopeJson) = 1),
    CONSTRAINT [CK_PartnershipLink_DataSharingScopeJson_IsJson] CHECK ([DataSharingScopeJson] IS NULL OR ISJSON([DataSharingScopeJson]) = 1)
);
GO
-- (54/63) governance.ContentRelease — Admin-edited content with draft and published versions. Also stores the Garden Rules.
CREATE TABLE [governance].[ContentRelease] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [TargetCode] nvarchar(120) NOT NULL,
    [VersionNo] int NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_ContentRelease_Status] DEFAULT ('Draft'),
    [PayloadJson] nvarchar(max) NOT NULL,
    [PublishedByPersonId] bigint NULL,
    [PublishedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_ContentRelease_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [RowVersion] rowversion NOT NULL,
    CONSTRAINT [PK_ContentRelease] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_ContentRelease_TargetCode_VersionNo] UNIQUE ([TargetCode], [VersionNo]),
    CONSTRAINT [CK_ContentRelease_Status] CHECK (Status IN ('Draft','Published','Superseded')),
    CONSTRAINT [CK_ContentRelease_PayloadJson_IsJson] CHECK (ISJSON([PayloadJson]) = 1)
);
GO
-- (55/63) ops.AuditEvent — The one history log: who did what to which row, with before/after status, reason and details. Timelines in the UI are read from it.
CREATE TABLE [ops].[AuditEvent] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [ActorPersonId] bigint NULL,
    [ActorCapacity] nvarchar(24) NULL,
    [ResourceKind] nvarchar(64) NOT NULL,
    [Action] nvarchar(64) NOT NULL,
    [BeforeStatus] nvarchar(40) NULL,
    [AfterStatus] nvarchar(40) NULL,
    [Reason] nvarchar(1000) NULL,
    [DetailJson] nvarchar(max) NULL,
    [AtUtc] datetime2(3) NOT NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_AuditEvent_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [ResourceId] bigint NOT NULL,
    CONSTRAINT [PK_AuditEvent] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_AuditEvent_DetailJson_IsJson] CHECK ([DetailJson] IS NULL OR ISJSON([DetailJson]) = 1)
);
GO
-- (56/63) ops.Notification — An in-app notification to one person (for example "you were removed from the initiative").
CREATE TABLE [ops].[Notification] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_Notification_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [RecipientPersonId] bigint NOT NULL,
    [EventPublicId] uniqueidentifier NOT NULL,
    [TemplateCode] nvarchar(80) NOT NULL,
    [ResourceKind] nvarchar(64) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_Notification_Status] DEFAULT ('Ready'),
    [ReadAtUtc] datetime2(3) NULL,
    [EmailOutboxMessageId] bigint NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Notification_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [ResourceId] bigint NULL,
    [ParamsJson] nvarchar(2000) NULL,
    CONSTRAINT [PK_Notification] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_Notification_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [UQ_Notification_RecipientPersonId_EventPublicId_TemplateCode] UNIQUE ([RecipientPersonId], [EventPublicId], [TemplateCode]),
    CONSTRAINT [CK_Notification_Status] CHECK (Status IN ('Pending','Ready','Read','Withdrawn')),
    CONSTRAINT [CK_Notification_ParamsJson_IsJson] CHECK ([ParamsJson] IS NULL OR ISJSON([ParamsJson]) = 1)
);
GO
-- (57/63) ops.OutboxMessage — Emails waiting to be sent reliably (OTP, invitations, removal notices).
CREATE TABLE [ops].[OutboxMessage] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [EventPublicId] uniqueidentifier NOT NULL,
    [EventType] nvarchar(120) NOT NULL,
    [Channel] nvarchar(16) NOT NULL CONSTRAINT [DF_OutboxMessage_Channel] DEFAULT ('Internal'),
    [PayloadJson] nvarchar(max) NOT NULL,
    [OccurredAtUtc] datetime2(3) NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_OutboxMessage_Status] DEFAULT ('Pending'),
    [Attempts] int NOT NULL CONSTRAINT [DF_OutboxMessage_Attempts] DEFAULT (0),
    [NextAttemptAtUtc] datetime2(3) NULL,
    [LastError] nvarchar(1000) NULL,
    [DeliveredAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_OutboxMessage_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [DedupKey] nvarchar(160) NOT NULL,
    CONSTRAINT [PK_OutboxMessage] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_OutboxMessage_EventPublicId_DedupKey] UNIQUE ([EventPublicId], [DedupKey]),
    CONSTRAINT [CK_OutboxMessage_Channel] CHECK (Channel IN ('Internal','Email')),
    CONSTRAINT [CK_OutboxMessage_Status] CHECK (Status IN ('Pending','Delivered','DeadLetter')),
    CONSTRAINT [CK_OutboxMessage_PayloadJson_IsJson] CHECK (ISJSON([PayloadJson]) = 1)
);
GO
-- (58/63) files.SecureFile — Every uploaded private file (verification proofs, excuses, incident files, submissions, Coach assignment resources, post images).
CREATE TABLE [files].[SecureFile] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_SecureFile_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [OwnerPersonId] bigint NULL,
    [Purpose] nvarchar(32) NOT NULL,
    [ObjectKey] nvarchar(300) NOT NULL,
    [MimeType] nvarchar(120) NOT NULL,
    [Bytes] bigint NOT NULL,
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_SecureFile_Status] DEFAULT ('Pending'),
    [DeletedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_SecureFile_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_SecureFile] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_SecureFile_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [UQ_SecureFile_ObjectKey] UNIQUE ([ObjectKey]),
    CONSTRAINT [CK_SecureFile_Status] CHECK (Status IN ('Pending','Available','Quarantined','Deleted')),
    CONSTRAINT [CK_SecureFile_Purpose] CHECK (Purpose IN ('VerificationEvidence','ExcuseAttachment','SubmissionAttachment','AssignmentResource','FormAnswer','IncidentAttachment','PostImage'))
);
GO
-- (59/63) billing.Subscription — One paid subscription and its lifecycle: DeepSprout Plus of one person, or Organization Growth of one organization, paid through Stripe Sandbox or JoPACC/CliQ Sandbox. Ended subscriptions stay as history; a person has at most one live personal subscription and an organization at most one live organization subscription.
CREATE TABLE [billing].[Subscription] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PersonId] bigint NOT NULL,
    [OrganizationId] bigint NULL,
    [PlanCode] nvarchar(24) NOT NULL CONSTRAINT [DF_Subscription_PlanCode] DEFAULT ('PersonalPlus'),
    [PlanInterval] nvarchar(12) NOT NULL,
    [Provider] nvarchar(12) NOT NULL CONSTRAINT [DF_Subscription_Provider] DEFAULT ('Stripe'),
    [Status] nvarchar(16) NOT NULL CONSTRAINT [DF_Subscription_Status] DEFAULT ('Pending'),
    [StripeCustomerId] varchar(255) NULL,
    [StripeCheckoutSessionId] varchar(255) NULL,
    [StripeSubscriptionId] varchar(255) NULL,
    [StripePriceId] varchar(255) NULL,
    [Currency] char(3) NOT NULL CONSTRAINT [DF_Subscription_Currency] DEFAULT ('USD'),
    [UnitAmountMinor] int NOT NULL,
    [CurrentPeriodStartUtc] datetime2(3) NULL,
    [CurrentPeriodEndUtc] datetime2(3) NULL,
    [CancelAtPeriodEnd] bit NOT NULL CONSTRAINT [DF_Subscription_CancelAtPeriodEnd] DEFAULT (0),
    [CancelAtUtc] datetime2(3) NULL,
    [CanceledAtUtc] datetime2(3) NULL,
    [EndedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Subscription_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    [UpdatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Subscription_UpdatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_Subscription] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_Subscription_PlanInterval] CHECK (PlanInterval IN ('Monthly','Annual')),
    CONSTRAINT [CK_Subscription_Status] CHECK (Status IN ('Pending','Incomplete','Active','PastDue','Unpaid','Paused','Cancelled','Expired')),
    CONSTRAINT [CK_Subscription_Currency] CHECK (Currency IN ('USD','JOD')),
    CONSTRAINT [CK_Subscription_Amount] CHECK (UnitAmountMinor > 0),
    CONSTRAINT [CK_Subscription_Linked] CHECK (Status IN ('Pending','Expired') OR Provider = 'JoPACC' OR StripeSubscriptionId IS NOT NULL),
    CONSTRAINT [CK_Subscription_PlanCode] CHECK ((PlanCode = 'PersonalPlus' AND OrganizationId IS NULL) OR (PlanCode = 'OrganizationGrowth' AND OrganizationId IS NOT NULL)),
    CONSTRAINT [CK_Subscription_Provider] CHECK ((Provider = 'Stripe' AND Currency = 'USD' AND StripeCustomerId IS NOT NULL AND StripePriceId IS NOT NULL) OR (Provider = 'JoPACC' AND Currency = 'JOD' AND StripeCustomerId IS NULL AND StripePriceId IS NULL AND StripeCheckoutSessionId IS NULL AND StripeSubscriptionId IS NULL))
);
GO
-- (60/63) billing.Payment — One payment of a subscription: a Stripe Sandbox invoice (paid or failed) or one JoPACC/CliQ Sandbox payment attempt and its verified outcome. Only Paid rows count as collected demo revenue.
CREATE TABLE [billing].[Payment] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [SubscriptionId] bigint NOT NULL,
    [Provider] nvarchar(12) NOT NULL CONSTRAINT [DF_Payment_Provider] DEFAULT ('Stripe'),
    [StripeInvoiceId] varchar(255) NULL,
    [StripePaymentIntentId] varchar(255) NULL,
    [IdempotencyKey] uniqueidentifier NULL,
    [ProviderMessageId] varchar(64) NULL,
    [ProviderInstructionId] varchar(64) NULL,
    [ProviderConfirmationId] varchar(64) NULL,
    [ProviderResult] nvarchar(40) NULL,
    [Status] nvarchar(12) NOT NULL,
    [BillingReason] nvarchar(40) NULL,
    [AmountMinor] int NOT NULL,
    [Currency] char(3) NOT NULL CONSTRAINT [DF_Payment_Currency] DEFAULT ('USD'),
    [InvoiceCreatedAtUtc] datetime2(3) NOT NULL,
    [PaidAtUtc] datetime2(3) NULL,
    [ExpiresAtUtc] datetime2(3) NULL,
    [LastCheckedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_Payment_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_Payment] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_Payment_Status] CHECK (Status IN ('Pending','Paid','Failed','Cancelled','Expired')),
    CONSTRAINT [CK_Payment_Currency] CHECK (Currency IN ('USD','JOD')),
    CONSTRAINT [CK_Payment_Amount] CHECK (AmountMinor >= 0),
    CONSTRAINT [CK_Payment_Paid] CHECK ((Status = 'Paid' AND PaidAtUtc IS NOT NULL) OR (Status <> 'Paid' AND PaidAtUtc IS NULL)),
    CONSTRAINT [CK_Payment_Provider] CHECK ((Provider = 'Stripe' AND Currency = 'USD' AND StripeInvoiceId IS NOT NULL AND IdempotencyKey IS NULL AND Status IN ('Paid','Failed')) OR (Provider = 'JoPACC' AND Currency = 'JOD' AND StripeInvoiceId IS NULL AND StripePaymentIntentId IS NULL AND IdempotencyKey IS NOT NULL))
);
GO
-- (61/63) billing.WebhookEvent — One signed Stripe webhook event and whether DeepSprout processed it. No raw payload or payment details are stored.
CREATE TABLE [billing].[WebhookEvent] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [StripeEventId] varchar(255) NOT NULL,
    [EventType] varchar(100) NOT NULL,
    [StripeCreatedAtUtc] datetime2(3) NOT NULL,
    [Status] nvarchar(12) NOT NULL CONSTRAINT [DF_WebhookEvent_Status] DEFAULT ('Received'),
    [DeliveryCount] int NOT NULL CONSTRAINT [DF_WebhookEvent_DeliveryCount] DEFAULT (1),
    [ReceivedAtUtc] datetime2(3) NOT NULL,
    [ProcessedAtUtc] datetime2(3) NULL,
    [ErrorCategory] nvarchar(40) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_WebhookEvent_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_WebhookEvent] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_WebhookEvent_StripeEventId] UNIQUE ([StripeEventId]),
    CONSTRAINT [CK_WebhookEvent_Status] CHECK (Status IN ('Received','Processed','Ignored','Failed')),
    CONSTRAINT [CK_WebhookEvent_Deliveries] CHECK (DeliveryCount >= 1),
    CONSTRAINT [CK_WebhookEvent_Processed] CHECK ((Status IN ('Processed','Ignored') AND ProcessedAtUtc IS NOT NULL) OR (Status IN ('Received','Failed') AND ProcessedAtUtc IS NULL))
);
GO
-- (62/63) billing.UsageCounter — Monthly usage of a metered allowance (Azm requests, Azm voice seconds) by one person or one organization.
CREATE TABLE [billing].[UsageCounter] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PersonId] bigint NULL,
    [OrganizationId] bigint NULL,
    [Metric] nvarchar(24) NOT NULL,
    [PeriodStart] date NOT NULL,
    [Used] int NOT NULL CONSTRAINT [DF_UsageCounter_Used] DEFAULT (0),
    [LastUsedAtUtc] datetime2(3) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_UsageCounter_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_UsageCounter] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [CK_UsageCounter_Owner] CHECK ((PersonId IS NOT NULL AND OrganizationId IS NULL) OR (PersonId IS NULL AND OrganizationId IS NOT NULL)),
    CONSTRAINT [CK_UsageCounter_Metric] CHECK (Metric IN ('AzmRequest','AzmVoiceSeconds')),
    CONSTRAINT [CK_UsageCounter_Used] CHECK (Used >= 0),
    CONSTRAINT [CK_UsageCounter_PeriodStart] CHECK (DAY(PeriodStart) = 1)
);
GO
-- (63/63) ops.PushSubscription — One browser on one device where a person allowed DeepSprout Web Push notifications. Payloads are generic and end-to-end encrypted; the notification itself stays in ops.Notification.
CREATE TABLE [ops].[PushSubscription] (
    [Id] bigint IDENTITY(1,1) NOT NULL,
    [PublicId] uniqueidentifier NOT NULL CONSTRAINT [DF_PushSubscription_PublicId] DEFAULT (NEWSEQUENTIALID()),
    [PersonId] bigint NOT NULL,
    [Endpoint] varchar(800) NOT NULL,
    [P256dh] varchar(120) NOT NULL,
    [Auth] varchar(40) NOT NULL,
    [DeviceLabel] nvarchar(60) NOT NULL,
    [LastNotificationId] bigint NOT NULL CONSTRAINT [DF_PushSubscription_LastNotificationId] DEFAULT (0),
    [FailureCount] int NOT NULL CONSTRAINT [DF_PushSubscription_FailureCount] DEFAULT (0),
    [LastSuccessAtUtc] datetime2(3) NULL,
    [LastFailureAtUtc] datetime2(3) NULL,
    [RevokedAtUtc] datetime2(3) NULL,
    [RevokeReason] nvarchar(16) NULL,
    [CreatedAtUtc] datetime2(3) NOT NULL CONSTRAINT [DF_PushSubscription_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [PK_PushSubscription] PRIMARY KEY CLUSTERED ([Id]),
    CONSTRAINT [UQ_PushSubscription_PublicId] UNIQUE ([PublicId]),
    CONSTRAINT [UQ_PushSubscription_Endpoint] UNIQUE ([Endpoint]),
    CONSTRAINT [CK_PushSubscription_RevokeReason] CHECK (RevokeReason IN ('Unsubscribed','SignedOut','Expired','Failed','Replaced')),
    CONSTRAINT [CK_PushSubscription_Revoked] CHECK ((RevokedAtUtc IS NULL AND RevokeReason IS NULL) OR (RevokedAtUtc IS NOT NULL AND RevokeReason IS NOT NULL)),
    CONSTRAINT [CK_PushSubscription_FailureCount] CHECK (FailureCount >= 0)
);
GO

-- 2.3 Foreign keys (single-column; all added after every table exists)
ALTER TABLE [iam].[OtpChallenge] ADD CONSTRAINT [FK_OtpChallenge_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [iam].[ConsentRecord] ADD CONSTRAINT [FK_ConsentRecord_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [org].[OrganizationMember] ADD CONSTRAINT [FK_OrganizationMember_OrganizationId] FOREIGN KEY ([OrganizationId]) REFERENCES [org].[Organization] ([Id]);
ALTER TABLE [org].[OrganizationMember] ADD CONSTRAINT [FK_OrganizationMember_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [org].[OrganizationMember] ADD CONSTRAINT [FK_OrganizationMember_GrantedByPersonId] FOREIGN KEY ([GrantedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [org].[VerificationCase] ADD CONSTRAINT [FK_VerificationCase_OrganizationId] FOREIGN KEY ([OrganizationId]) REFERENCES [org].[Organization] ([Id]);
ALTER TABLE [org].[VerificationCase] ADD CONSTRAINT [FK_VerificationCase_ApplicantPersonId] FOREIGN KEY ([ApplicantPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [org].[VerificationCase] ADD CONSTRAINT [FK_VerificationCase_DecidedByPersonId] FOREIGN KEY ([DecidedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [org].[VerificationCase] ADD CONSTRAINT [FK_VerificationCase_EvidenceFileId] FOREIGN KEY ([EvidenceFileId]) REFERENCES [files].[SecureFile] ([Id]);
ALTER TABLE [org].[StaffAppointment] ADD CONSTRAINT [FK_StaffAppointment_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [org].[StaffAppointment] ADD CONSTRAINT [FK_StaffAppointment_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [org].[StaffAppointment] ADD CONSTRAINT [FK_StaffAppointment_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [org].[StaffAppointment] ADD CONSTRAINT [FK_StaffAppointment_InvitedByPersonId] FOREIGN KEY ([InvitedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [personal].[IndividualProfile] ADD CONSTRAINT [FK_IndividualProfile_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [personal].[IndividualProfile] ADD CONSTRAINT [FK_IndividualProfile_LastAssessmentAttemptId] FOREIGN KEY ([LastAssessmentAttemptId]) REFERENCES [lab].[AssessmentAttempt] ([Id]);
ALTER TABLE [lab].[AssessmentAttempt] ADD CONSTRAINT [FK_AssessmentAttempt_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [lab].[AssessmentAttempt] ADD CONSTRAINT [FK_AssessmentAttempt_InstrumentVersionId] FOREIGN KEY ([InstrumentVersionId]) REFERENCES [lab].[InstrumentVersion] ([Id]);
ALTER TABLE [recovery].[RecoveryCycle] ADD CONSTRAINT [FK_RecoveryCycle_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [recovery].[PlanRevision] ADD CONSTRAINT [FK_PlanRevision_CycleId] FOREIGN KEY ([CycleId]) REFERENCES [recovery].[RecoveryCycle] ([Id]);
ALTER TABLE [recovery].[ScheduledAction] ADD CONSTRAINT [FK_ScheduledAction_CycleId] FOREIGN KEY ([CycleId]) REFERENCES [recovery].[RecoveryCycle] ([Id]);
ALTER TABLE [recovery].[ScheduledAction] ADD CONSTRAINT [FK_ScheduledAction_PlanRevisionId] FOREIGN KEY ([PlanRevisionId]) REFERENCES [recovery].[PlanRevision] ([Id]);
ALTER TABLE [recovery].[ScheduledAction] ADD CONSTRAINT [FK_ScheduledAction_PracticeVersionId] FOREIGN KEY ([PracticeVersionId]) REFERENCES [activity].[PracticeVersion] ([Id]);
ALTER TABLE [recovery].[ScheduledAction] ADD CONSTRAINT [FK_ScheduledAction_RoutineId] FOREIGN KEY ([RoutineId]) REFERENCES [activity].[OfflineRoutine] ([Id]);
ALTER TABLE [recovery].[ScheduledAction] ADD CONSTRAINT [FK_ScheduledAction_CompletedAttemptId] FOREIGN KEY ([CompletedAttemptId]) REFERENCES [activity].[PracticeAttempt] ([Id]);
ALTER TABLE [recovery].[ScheduledAction] ADD CONSTRAINT [FK_ScheduledAction_RescheduledToActionId] FOREIGN KEY ([RescheduledToActionId]) REFERENCES [recovery].[ScheduledAction] ([Id]);
ALTER TABLE [recovery].[ScheduledAction] ADD CONSTRAINT [FK_ScheduledAction_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [recovery].[WeeklyReview] ADD CONSTRAINT [FK_WeeklyReview_CycleId] FOREIGN KEY ([CycleId]) REFERENCES [recovery].[RecoveryCycle] ([Id]);
ALTER TABLE [recovery].[WeeklyReview] ADD CONSTRAINT [FK_WeeklyReview_ResultingRevisionId] FOREIGN KEY ([ResultingRevisionId]) REFERENCES [recovery].[PlanRevision] ([Id]);
ALTER TABLE [activity].[PracticeVersion] ADD CONSTRAINT [FK_PracticeVersion_DefinitionId] FOREIGN KEY ([DefinitionId]) REFERENCES [activity].[PracticeDefinition] ([Id]);
ALTER TABLE [activity].[PracticeAttempt] ADD CONSTRAINT [FK_PracticeAttempt_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [activity].[PracticeAttempt] ADD CONSTRAINT [FK_PracticeAttempt_PracticeVersionId] FOREIGN KEY ([PracticeVersionId]) REFERENCES [activity].[PracticeVersion] ([Id]);
ALTER TABLE [activity].[PracticeAttempt] ADD CONSTRAINT [FK_PracticeAttempt_ScheduledActionId] FOREIGN KEY ([ScheduledActionId]) REFERENCES [recovery].[ScheduledAction] ([Id]);
ALTER TABLE [activity].[OfflineRoutine] ADD CONSTRAINT [FK_OfflineRoutine_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [activity].[RoutineCheckIn] ADD CONSTRAINT [FK_RoutineCheckIn_RoutineId] FOREIGN KEY ([RoutineId]) REFERENCES [activity].[OfflineRoutine] ([Id]);
ALTER TABLE [activity].[RoutineCheckIn] ADD CONSTRAINT [FK_RoutineCheckIn_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [shield].[ExtensionInstallation] ADD CONSTRAINT [FK_ExtensionInstallation_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [shield].[ProtectionSession] ADD CONSTRAINT [FK_ProtectionSession_InstallationId] FOREIGN KEY ([InstallationId]) REFERENCES [shield].[ExtensionInstallation] ([Id]);
ALTER TABLE [shield].[ProtectionSession] ADD CONSTRAINT [FK_ProtectionSession_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [shield].[BrowserUsagePeriod] ADD CONSTRAINT [FK_BrowserUsagePeriod_InstallationId] FOREIGN KEY ([InstallationId]) REFERENCES [shield].[ExtensionInstallation] ([Id]);
ALTER TABLE [shield].[BrowserUsagePeriod] ADD CONSTRAINT [FK_BrowserUsagePeriod_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [institution].[Initiative] ADD CONSTRAINT [FK_Initiative_InstitutionId] FOREIGN KEY ([InstitutionId]) REFERENCES [org].[Organization] ([Id]);
ALTER TABLE [institution].[Initiative] ADD CONSTRAINT [FK_Initiative_CurrentRevisionId] FOREIGN KEY ([CurrentRevisionId]) REFERENCES [institution].[InitiativeRevision] ([Id]);
ALTER TABLE [institution].[InitiativeRevision] ADD CONSTRAINT [FK_InitiativeRevision_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [institution].[InitiativeRevision] ADD CONSTRAINT [FK_InitiativeRevision_RegistrationFormVersionId] FOREIGN KEY ([RegistrationFormVersionId]) REFERENCES [forms].[FormVersion] ([Id]);
ALTER TABLE [institution].[InitiativeRevision] ADD CONSTRAINT [FK_InitiativeRevision_PublishedByPersonId] FOREIGN KEY ([PublishedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [institution].[InitiativeApplication] ADD CONSTRAINT [FK_InitiativeApplication_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [institution].[InitiativeApplication] ADD CONSTRAINT [FK_InitiativeApplication_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [institution].[InitiativeApplication] ADD CONSTRAINT [FK_InitiativeApplication_TermsRevisionId] FOREIGN KEY ([TermsRevisionId]) REFERENCES [institution].[InitiativeRevision] ([Id]);
ALTER TABLE [institution].[InitiativeApplication] ADD CONSTRAINT [FK_InitiativeApplication_RegistrationResponseId] FOREIGN KEY ([RegistrationResponseId]) REFERENCES [forms].[FormResponse] ([Id]);
ALTER TABLE [coach].[CoachProgram] ADD CONSTRAINT [FK_CoachProgram_OwnerPersonId] FOREIGN KEY ([OwnerPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [coach].[OperationalGroup] ADD CONSTRAINT [FK_OperationalGroup_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [coach].[OperationalGroup] ADD CONSTRAINT [FK_OperationalGroup_ProgramId] FOREIGN KEY ([ProgramId]) REFERENCES [coach].[CoachProgram] ([Id]);
ALTER TABLE [coach].[OperationalGroup] ADD CONSTRAINT [FK_OperationalGroup_CoachPersonId] FOREIGN KEY ([CoachPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [coach].[OperationalGroup] ADD CONSTRAINT [FK_OperationalGroup_CoachStaffAppointmentId] FOREIGN KEY ([CoachStaffAppointmentId]) REFERENCES [org].[StaffAppointment] ([Id]);
ALTER TABLE [coach].[GroupMembership] ADD CONSTRAINT [FK_GroupMembership_GroupId] FOREIGN KEY ([GroupId]) REFERENCES [coach].[OperationalGroup] ([Id]);
ALTER TABLE [coach].[GroupMembership] ADD CONSTRAINT [FK_GroupMembership_ApplicationId] FOREIGN KEY ([ApplicationId]) REFERENCES [institution].[InitiativeApplication] ([Id]);
ALTER TABLE [coach].[GroupMembership] ADD CONSTRAINT [FK_GroupMembership_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [coach].[GroupMembership] ADD CONSTRAINT [FK_GroupMembership_InvitedByPersonId] FOREIGN KEY ([InvitedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [task].[Assignment] ADD CONSTRAINT [FK_Assignment_PracticeVersionId] FOREIGN KEY ([PracticeVersionId]) REFERENCES [activity].[PracticeVersion] ([Id]);
ALTER TABLE [task].[Assignment] ADD CONSTRAINT [FK_Assignment_GroupId] FOREIGN KEY ([GroupId]) REFERENCES [coach].[OperationalGroup] ([Id]);
ALTER TABLE [task].[Assignment] ADD CONSTRAINT [FK_Assignment_AuthorPersonId] FOREIGN KEY ([AuthorPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [task].[AssignmentRecipient] ADD CONSTRAINT [FK_AssignmentRecipient_AssignmentId] FOREIGN KEY ([AssignmentId]) REFERENCES [task].[Assignment] ([Id]);
ALTER TABLE [task].[AssignmentRecipient] ADD CONSTRAINT [FK_AssignmentRecipient_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [task].[SubmissionAttempt] ADD CONSTRAINT [FK_SubmissionAttempt_RecipientId] FOREIGN KEY ([RecipientId]) REFERENCES [task].[AssignmentRecipient] ([Id]);
ALTER TABLE [task].[SubmissionAttempt] ADD CONSTRAINT [FK_SubmissionAttempt_PracticeAttemptId] FOREIGN KEY ([PracticeAttemptId]) REFERENCES [activity].[PracticeAttempt] ([Id]);
ALTER TABLE [task].[SubmissionAttempt] ADD CONSTRAINT [FK_SubmissionAttempt_FileId] FOREIGN KEY ([FileId]) REFERENCES [files].[SecureFile] ([Id]);
ALTER TABLE [task].[SubmissionAttempt] ADD CONSTRAINT [FK_SubmissionAttempt_ReceivedByPersonId] FOREIGN KEY ([ReceivedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [task].[ReviewDecision] ADD CONSTRAINT [FK_ReviewDecision_AttemptId] FOREIGN KEY ([AttemptId]) REFERENCES [task].[SubmissionAttempt] ([Id]);
ALTER TABLE [task].[ReviewDecision] ADD CONSTRAINT [FK_ReviewDecision_SupersedesId] FOREIGN KEY ([SupersedesId]) REFERENCES [task].[ReviewDecision] ([Id]);
ALTER TABLE [task].[ReviewDecision] ADD CONSTRAINT [FK_ReviewDecision_ReviewerPersonId] FOREIGN KEY ([ReviewerPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [task].[OperationalReport] ADD CONSTRAINT [FK_OperationalReport_GroupId] FOREIGN KEY ([GroupId]) REFERENCES [coach].[OperationalGroup] ([Id]);
ALTER TABLE [task].[OperationalReport] ADD CONSTRAINT [FK_OperationalReport_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [task].[OperationalReport] ADD CONSTRAINT [FK_OperationalReport_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [task].[OperationalReport] ADD CONSTRAINT [FK_OperationalReport_IncludedInReportId] FOREIGN KEY ([IncludedInReportId]) REFERENCES [task].[OperationalReport] ([Id]);
ALTER TABLE [task].[OperationalReport] ADD CONSTRAINT [FK_OperationalReport_AuthorPersonId] FOREIGN KEY ([AuthorPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [task].[OperationalReport] ADD CONSTRAINT [FK_OperationalReport_ReviewedByPersonId] FOREIGN KEY ([ReviewedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[Session] ADD CONSTRAINT [FK_Session_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [session].[Session] ADD CONSTRAINT [FK_Session_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [session].[Session] ADD CONSTRAINT [FK_Session_MeetingAudiencePersonId] FOREIGN KEY ([MeetingAudiencePersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[Session] ADD CONSTRAINT [FK_Session_HostPersonId] FOREIGN KEY ([HostPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[Session] ADD CONSTRAINT [FK_Session_HostStaffAppointmentId] FOREIGN KEY ([HostStaffAppointmentId]) REFERENCES [org].[StaffAppointment] ([Id]);
ALTER TABLE [session].[SessionDuty] ADD CONSTRAINT [FK_SessionDuty_SessionId] FOREIGN KEY ([SessionId]) REFERENCES [session].[Session] ([Id]);
ALTER TABLE [session].[SessionDuty] ADD CONSTRAINT [FK_SessionDuty_StaffAppointmentId] FOREIGN KEY ([StaffAppointmentId]) REFERENCES [org].[StaffAppointment] ([Id]);
ALTER TABLE [session].[SessionDuty] ADD CONSTRAINT [FK_SessionDuty_AssignedByPersonId] FOREIGN KEY ([AssignedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[SessionRegistration] ADD CONSTRAINT [FK_SessionRegistration_SessionId] FOREIGN KEY ([SessionId]) REFERENCES [session].[Session] ([Id]);
ALTER TABLE [session].[SessionRegistration] ADD CONSTRAINT [FK_SessionRegistration_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[SessionRegistration] ADD CONSTRAINT [FK_SessionRegistration_RegistrationResponseId] FOREIGN KEY ([RegistrationResponseId]) REFERENCES [forms].[FormResponse] ([Id]);
ALTER TABLE [session].[Attendance] ADD CONSTRAINT [FK_Attendance_SessionId] FOREIGN KEY ([SessionId]) REFERENCES [session].[Session] ([Id]);
ALTER TABLE [session].[Attendance] ADD CONSTRAINT [FK_Attendance_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[Attendance] ADD CONSTRAINT [FK_Attendance_RegistrationId] FOREIGN KEY ([RegistrationId]) REFERENCES [session].[SessionRegistration] ([Id]);
ALTER TABLE [session].[Attendance] ADD CONSTRAINT [FK_Attendance_BookingId] FOREIGN KEY ([BookingId]) REFERENCES [provider].[ExperienceBooking] ([Id]);
ALTER TABLE [session].[Attendance] ADD CONSTRAINT [FK_Attendance_RecordedByPersonId] FOREIGN KEY ([RecordedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[AbsenceExcuse] ADD CONSTRAINT [FK_AbsenceExcuse_AttendanceId] FOREIGN KEY ([AttendanceId]) REFERENCES [session].[Attendance] ([Id]);
ALTER TABLE [session].[AbsenceExcuse] ADD CONSTRAINT [FK_AbsenceExcuse_FileId] FOREIGN KEY ([FileId]) REFERENCES [files].[SecureFile] ([Id]);
ALTER TABLE [session].[AbsenceExcuse] ADD CONSTRAINT [FK_AbsenceExcuse_RecommendedByPersonId] FOREIGN KEY ([RecommendedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[AbsenceExcuse] ADD CONSTRAINT [FK_AbsenceExcuse_DecidedByPersonId] FOREIGN KEY ([DecidedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[AbsenceExcuse] ADD CONSTRAINT [FK_AbsenceExcuse_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[Completion] ADD CONSTRAINT [FK_Completion_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [session].[Completion] ADD CONSTRAINT [FK_Completion_ApplicationId] FOREIGN KEY ([ApplicationId]) REFERENCES [institution].[InitiativeApplication] ([Id]);
ALTER TABLE [session].[Completion] ADD CONSTRAINT [FK_Completion_ProgramId] FOREIGN KEY ([ProgramId]) REFERENCES [coach].[CoachProgram] ([Id]);
ALTER TABLE [session].[Completion] ADD CONSTRAINT [FK_Completion_BookingId] FOREIGN KEY ([BookingId]) REFERENCES [provider].[ExperienceBooking] ([Id]);
ALTER TABLE [session].[Completion] ADD CONSTRAINT [FK_Completion_EvaluatorPersonId] FOREIGN KEY ([EvaluatorPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [provider].[Experience] ADD CONSTRAINT [FK_Experience_OrganizationId] FOREIGN KEY ([OrganizationId]) REFERENCES [org].[Organization] ([Id]);
ALTER TABLE [provider].[Experience] ADD CONSTRAINT [FK_Experience_CurrentRevisionId] FOREIGN KEY ([CurrentRevisionId]) REFERENCES [provider].[ExperienceRevision] ([Id]);
ALTER TABLE [provider].[Experience] ADD CONSTRAINT [FK_Experience_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [provider].[ExperienceRevision] ADD CONSTRAINT [FK_ExperienceRevision_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [provider].[ExperienceRevision] ADD CONSTRAINT [FK_ExperienceRevision_ParticipantFormVersionId] FOREIGN KEY ([ParticipantFormVersionId]) REFERENCES [forms].[FormVersion] ([Id]);
ALTER TABLE [provider].[ExperienceRevision] ADD CONSTRAINT [FK_ExperienceRevision_PublishedByPersonId] FOREIGN KEY ([PublishedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [provider].[ExperienceBooking] ADD CONSTRAINT [FK_ExperienceBooking_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [provider].[ExperienceBooking] ADD CONSTRAINT [FK_ExperienceBooking_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [provider].[ExperienceBooking] ADD CONSTRAINT [FK_ExperienceBooking_RevisionId] FOREIGN KEY ([RevisionId]) REFERENCES [provider].[ExperienceRevision] ([Id]);
ALTER TABLE [provider].[ExperienceBooking] ADD CONSTRAINT [FK_ExperienceBooking_ParticipantResponseId] FOREIGN KEY ([ParticipantResponseId]) REFERENCES [forms].[FormResponse] ([Id]);
ALTER TABLE [provider].[ExperienceBooking] ADD CONSTRAINT [FK_ExperienceBooking_CohortId] FOREIGN KEY ([CohortId]) REFERENCES [provider].[ProviderCohort] ([Id]);
ALTER TABLE [provider].[ProviderCohort] ADD CONSTRAINT [FK_ProviderCohort_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [provider].[ProviderCohort] ADD CONSTRAINT [FK_ProviderCohort_SupervisorAppointmentId] FOREIGN KEY ([SupervisorAppointmentId]) REFERENCES [org].[StaffAppointment] ([Id]);
ALTER TABLE [provider].[ProviderIncident] ADD CONSTRAINT [FK_ProviderIncident_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [provider].[ProviderIncident] ADD CONSTRAINT [FK_ProviderIncident_SessionId] FOREIGN KEY ([SessionId]) REFERENCES [session].[Session] ([Id]);
ALTER TABLE [provider].[ProviderIncident] ADD CONSTRAINT [FK_ProviderIncident_BookingId] FOREIGN KEY ([BookingId]) REFERENCES [provider].[ExperienceBooking] ([Id]);
ALTER TABLE [provider].[ProviderIncident] ADD CONSTRAINT [FK_ProviderIncident_ReportedByPersonId] FOREIGN KEY ([ReportedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [provider].[ProviderIncident] ADD CONSTRAINT [FK_ProviderIncident_FileId] FOREIGN KEY ([FileId]) REFERENCES [files].[SecureFile] ([Id]);
ALTER TABLE [forms].[Form] ADD CONSTRAINT [FK_Form_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [forms].[Form] ADD CONSTRAINT [FK_Form_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [forms].[Form] ADD CONSTRAINT [FK_Form_CurrentVersionId] FOREIGN KEY ([CurrentVersionId]) REFERENCES [forms].[FormVersion] ([Id]);
ALTER TABLE [forms].[FormVersion] ADD CONSTRAINT [FK_FormVersion_FormId] FOREIGN KEY ([FormId]) REFERENCES [forms].[Form] ([Id]);
ALTER TABLE [forms].[FormVersion] ADD CONSTRAINT [FK_FormVersion_PublishedByPersonId] FOREIGN KEY ([PublishedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [forms].[FormResponse] ADD CONSTRAINT [FK_FormResponse_FormVersionId] FOREIGN KEY ([FormVersionId]) REFERENCES [forms].[FormVersion] ([Id]);
ALTER TABLE [forms].[FormResponse] ADD CONSTRAINT [FK_FormResponse_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [forms].[CompetitionJudgment] ADD CONSTRAINT [FK_CompetitionJudgment_ResponseId] FOREIGN KEY ([ResponseId]) REFERENCES [forms].[FormResponse] ([Id]);
ALTER TABLE [forms].[CompetitionJudgment] ADD CONSTRAINT [FK_CompetitionJudgment_JudgePersonId] FOREIGN KEY ([JudgePersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [community].[Post] ADD CONSTRAINT [FK_Post_AuthorPersonId] FOREIGN KEY ([AuthorPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [community].[Post] ADD CONSTRAINT [FK_Post_ImageFileId] FOREIGN KEY ([ImageFileId]) REFERENCES [files].[SecureFile] ([Id]);
ALTER TABLE [community].[Comment] ADD CONSTRAINT [FK_Comment_PostId] FOREIGN KEY ([PostId]) REFERENCES [community].[Post] ([Id]);
ALTER TABLE [community].[Comment] ADD CONSTRAINT [FK_Comment_AuthorPersonId] FOREIGN KEY ([AuthorPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [community].[PostInteraction] ADD CONSTRAINT [FK_PostInteraction_PostId] FOREIGN KEY ([PostId]) REFERENCES [community].[Post] ([Id]);
ALTER TABLE [community].[PostInteraction] ADD CONSTRAINT [FK_PostInteraction_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [community].[ContentReport] ADD CONSTRAINT [FK_ContentReport_ResolvedByPersonId] FOREIGN KEY ([ResolvedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [community].[ContentReport] ADD CONSTRAINT [FK_ContentReport_PostId] FOREIGN KEY ([PostId]) REFERENCES [community].[Post] ([Id]);
ALTER TABLE [community].[ContentReport] ADD CONSTRAINT [FK_ContentReport_CommentId] FOREIGN KEY ([CommentId]) REFERENCES [community].[Comment] ([Id]);
ALTER TABLE [community].[ContentReport] ADD CONSTRAINT [FK_ContentReport_ReporterPersonId] FOREIGN KEY ([ReporterPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [partnership].[PartnershipLink] ADD CONSTRAINT [FK_PartnershipLink_InitiativeId] FOREIGN KEY ([InitiativeId]) REFERENCES [institution].[Initiative] ([Id]);
ALTER TABLE [partnership].[PartnershipLink] ADD CONSTRAINT [FK_PartnershipLink_ProgramId] FOREIGN KEY ([ProgramId]) REFERENCES [coach].[CoachProgram] ([Id]);
ALTER TABLE [partnership].[PartnershipLink] ADD CONSTRAINT [FK_PartnershipLink_ExperienceId] FOREIGN KEY ([ExperienceId]) REFERENCES [provider].[Experience] ([Id]);
ALTER TABLE [partnership].[PartnershipLink] ADD CONSTRAINT [FK_PartnershipLink_RequestedByPersonId] FOREIGN KEY ([RequestedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [partnership].[PartnershipLink] ADD CONSTRAINT [FK_PartnershipLink_RespondedByPersonId] FOREIGN KEY ([RespondedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [partnership].[PartnershipLink] ADD CONSTRAINT [FK_PartnershipLink_EndedByPersonId] FOREIGN KEY ([EndedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [governance].[ContentRelease] ADD CONSTRAINT [FK_ContentRelease_PublishedByPersonId] FOREIGN KEY ([PublishedByPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [ops].[AuditEvent] ADD CONSTRAINT [FK_AuditEvent_ActorPersonId] FOREIGN KEY ([ActorPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [ops].[Notification] ADD CONSTRAINT [FK_Notification_RecipientPersonId] FOREIGN KEY ([RecipientPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [ops].[Notification] ADD CONSTRAINT [FK_Notification_EmailOutboxMessageId] FOREIGN KEY ([EmailOutboxMessageId]) REFERENCES [ops].[OutboxMessage] ([Id]);
ALTER TABLE [files].[SecureFile] ADD CONSTRAINT [FK_SecureFile_OwnerPersonId] FOREIGN KEY ([OwnerPersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [billing].[Subscription] ADD CONSTRAINT [FK_Subscription_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [billing].[Subscription] ADD CONSTRAINT [FK_Subscription_OrganizationId] FOREIGN KEY ([OrganizationId]) REFERENCES [org].[Organization] ([Id]);
ALTER TABLE [billing].[Payment] ADD CONSTRAINT [FK_Payment_SubscriptionId] FOREIGN KEY ([SubscriptionId]) REFERENCES [billing].[Subscription] ([Id]);
ALTER TABLE [billing].[UsageCounter] ADD CONSTRAINT [FK_UsageCounter_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
ALTER TABLE [billing].[UsageCounter] ADD CONSTRAINT [FK_UsageCounter_OrganizationId] FOREIGN KEY ([OrganizationId]) REFERENCES [org].[Organization] ([Id]);
ALTER TABLE [ops].[PushSubscription] ADD CONSTRAINT [FK_PushSubscription_PersonId] FOREIGN KEY ([PersonId]) REFERENCES [iam].[Person] ([Id]);
GO

-- 2.4 Filtered unique indexes ("one live X") and query indexes
CREATE UNIQUE NONCLUSTERED INDEX [UX_Person_NormalizedEmail_1] ON [iam].[Person] ([NormalizedEmail]) WHERE NormalizedEmail IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_OtpChallenge_NormalizedEmail_Purpose] ON [iam].[OtpChallenge] ([NormalizedEmail], [Purpose]) WHERE Status = 'Issued';
CREATE NONCLUSTERED INDEX [IX_OtpChallenge_PersonId] ON [iam].[OtpChallenge] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_ConsentRecord_PersonId_PurposeCode_DecidedAtUtc] ON [iam].[ConsentRecord] ([PersonId], [PurposeCode], [DecidedAtUtc]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_OrganizationMember_OrganizationId_PersonId_1] ON [org].[OrganizationMember] ([OrganizationId], [PersonId]) WHERE Status = 'Active';
CREATE NONCLUSTERED INDEX [IX_OrganizationMember_PersonId] ON [org].[OrganizationMember] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_OrganizationMember_GrantedByPersonId] ON [org].[OrganizationMember] ([GrantedByPersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_VerificationCase_OrganizationId_1] ON [org].[VerificationCase] ([OrganizationId]) WHERE OrganizationId IS NOT NULL AND Status IN ('Submitted','MoreInfo');
CREATE UNIQUE NONCLUSTERED INDEX [UX_VerificationCase_ApplicantPersonId_2] ON [org].[VerificationCase] ([ApplicantPersonId]) WHERE Kind = 'Coach' AND Status IN ('Submitted','MoreInfo','Approved','Suspended');
CREATE NONCLUSTERED INDEX [IX_VerificationCase_DecidedByPersonId] ON [org].[VerificationCase] ([DecidedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_VerificationCase_EvidenceFileId] ON [org].[VerificationCase] ([EvidenceFileId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_StaffAppointment_InitiativeId_NormalizedEmail_Role_1] ON [org].[StaffAppointment] ([InitiativeId], [NormalizedEmail], [Role]) WHERE InitiativeId IS NOT NULL AND Status = 'Pending';
CREATE UNIQUE NONCLUSTERED INDEX [UX_StaffAppointment_ExperienceId_NormalizedEmail_2] ON [org].[StaffAppointment] ([ExperienceId], [NormalizedEmail]) WHERE ExperienceId IS NOT NULL AND Status = 'Pending';
CREATE UNIQUE NONCLUSTERED INDEX [UX_StaffAppointment_InitiativeId_PersonId_Role_3] ON [org].[StaffAppointment] ([InitiativeId], [PersonId], [Role]) WHERE InitiativeId IS NOT NULL AND Status = 'Active';
CREATE UNIQUE NONCLUSTERED INDEX [UX_StaffAppointment_ExperienceId_PersonId_4] ON [org].[StaffAppointment] ([ExperienceId], [PersonId]) WHERE ExperienceId IS NOT NULL AND Status = 'Active';
CREATE UNIQUE NONCLUSTERED INDEX [UX_StaffAppointment_TokenHash_5] ON [org].[StaffAppointment] ([TokenHash]) WHERE TokenHash IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_StaffAppointment_InitiativeId_Role] ON [org].[StaffAppointment] ([InitiativeId], [Role]) WHERE Status = 'Active';
CREATE NONCLUSTERED INDEX [IX_StaffAppointment_PersonId] ON [org].[StaffAppointment] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_StaffAppointment_InvitedByPersonId] ON [org].[StaffAppointment] ([InvitedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_IndividualProfile_LastAssessmentAttemptId] ON [personal].[IndividualProfile] ([LastAssessmentAttemptId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_AssessmentAttempt_PersonId_InstrumentCode_1] ON [lab].[AssessmentAttempt] ([PersonId], [InstrumentCode]) WHERE Kind = 'Baseline' AND Status = 'Valid';
CREATE UNIQUE NONCLUSTERED INDEX [UX_AssessmentAttempt_PersonId_InstrumentCode_WindowKey_2] ON [lab].[AssessmentAttempt] ([PersonId], [InstrumentCode], [WindowKey]) WHERE Kind = 'Official' AND Status = 'Valid';
CREATE NONCLUSTERED INDEX [IX_AssessmentAttempt_InstrumentVersionId] ON [lab].[AssessmentAttempt] ([InstrumentVersionId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_RecoveryCycle_PersonId_1] ON [recovery].[RecoveryCycle] ([PersonId]) WHERE Status IN ('Draft','Preview','Active','ReviewDue','Paused');
CREATE UNIQUE NONCLUSTERED INDEX [UX_PlanRevision_CycleId_1] ON [recovery].[PlanRevision] ([CycleId]) WHERE Status = 'Accepted';
CREATE UNIQUE NONCLUSTERED INDEX [UX_PlanRevision_CycleId_2] ON [recovery].[PlanRevision] ([CycleId]) WHERE Status = 'Draft';
CREATE UNIQUE NONCLUSTERED INDEX [UX_ScheduledAction_CompletedAttemptId_1] ON [recovery].[ScheduledAction] ([CompletedAttemptId]) WHERE CompletedAttemptId IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_ScheduledAction_PersonId_LocalDate] ON [recovery].[ScheduledAction] ([PersonId], [LocalDate]);
CREATE NONCLUSTERED INDEX [IX_ScheduledAction_CycleId] ON [recovery].[ScheduledAction] ([CycleId]);
CREATE NONCLUSTERED INDEX [IX_ScheduledAction_PlanRevisionId] ON [recovery].[ScheduledAction] ([PlanRevisionId]);
CREATE NONCLUSTERED INDEX [IX_ScheduledAction_PracticeVersionId] ON [recovery].[ScheduledAction] ([PracticeVersionId]);
CREATE NONCLUSTERED INDEX [IX_ScheduledAction_RoutineId] ON [recovery].[ScheduledAction] ([RoutineId]);
CREATE NONCLUSTERED INDEX [IX_ScheduledAction_RescheduledToActionId] ON [recovery].[ScheduledAction] ([RescheduledToActionId]);
CREATE NONCLUSTERED INDEX [IX_WeeklyReview_ResultingRevisionId] ON [recovery].[WeeklyReview] ([ResultingRevisionId]);
CREATE NONCLUSTERED INDEX [IX_PracticeAttempt_PersonId_StartedAtUtc] ON [activity].[PracticeAttempt] ([PersonId], [StartedAtUtc]);
CREATE NONCLUSTERED INDEX [IX_PracticeAttempt_PracticeVersionId] ON [activity].[PracticeAttempt] ([PracticeVersionId]);
CREATE NONCLUSTERED INDEX [IX_PracticeAttempt_ScheduledActionId] ON [activity].[PracticeAttempt] ([ScheduledActionId]);
CREATE NONCLUSTERED INDEX [IX_OfflineRoutine_PersonId] ON [activity].[OfflineRoutine] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_RoutineCheckIn_PersonId] ON [activity].[RoutineCheckIn] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_ExtensionInstallation_PersonId] ON [shield].[ExtensionInstallation] ([PersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_ProtectionSession_InstallationId_1] ON [shield].[ProtectionSession] ([InstallationId]) WHERE Status IN ('Requested','Active');
CREATE NONCLUSTERED INDEX [IX_ProtectionSession_PersonId] ON [shield].[ProtectionSession] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_BrowserUsagePeriod_PersonId_LocalDate] ON [shield].[BrowserUsagePeriod] ([PersonId], [LocalDate]);
CREATE NONCLUSTERED INDEX [IX_Initiative_InstitutionId] ON [institution].[Initiative] ([InstitutionId]);
CREATE NONCLUSTERED INDEX [IX_Initiative_CurrentRevisionId] ON [institution].[Initiative] ([CurrentRevisionId]);
CREATE NONCLUSTERED INDEX [IX_InitiativeRevision_RegistrationFormVersionId] ON [institution].[InitiativeRevision] ([RegistrationFormVersionId]);
CREATE NONCLUSTERED INDEX [IX_InitiativeRevision_PublishedByPersonId] ON [institution].[InitiativeRevision] ([PublishedByPersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_InitiativeApplication_InitiativeId_PersonId_1] ON [institution].[InitiativeApplication] ([InitiativeId], [PersonId]) WHERE Status IN ('Pending','Queued','Offered','Accepted','Suspended','Blocked');
CREATE UNIQUE NONCLUSTERED INDEX [UX_InitiativeApplication_PersonId_2] ON [institution].[InitiativeApplication] ([PersonId]) WHERE Status IN ('Accepted','Suspended');
CREATE NONCLUSTERED INDEX [IX_InitiativeApplication_InitiativeId] ON [institution].[InitiativeApplication] ([InitiativeId]) WHERE Status IN ('Offered','Accepted','Suspended');
CREATE NONCLUSTERED INDEX [IX_InitiativeApplication_InitiativeId_QueuedAtUtc] ON [institution].[InitiativeApplication] ([InitiativeId], [QueuedAtUtc]) WHERE Status = 'Queued';
CREATE NONCLUSTERED INDEX [IX_InitiativeApplication_TermsRevisionId] ON [institution].[InitiativeApplication] ([TermsRevisionId]);
CREATE NONCLUSTERED INDEX [IX_InitiativeApplication_RegistrationResponseId] ON [institution].[InitiativeApplication] ([RegistrationResponseId]);
CREATE NONCLUSTERED INDEX [IX_CoachProgram_OwnerPersonId] ON [coach].[CoachProgram] ([OwnerPersonId]);
CREATE NONCLUSTERED INDEX [IX_OperationalGroup_InitiativeId] ON [coach].[OperationalGroup] ([InitiativeId]);
CREATE NONCLUSTERED INDEX [IX_OperationalGroup_ProgramId] ON [coach].[OperationalGroup] ([ProgramId]);
CREATE NONCLUSTERED INDEX [IX_OperationalGroup_CoachPersonId] ON [coach].[OperationalGroup] ([CoachPersonId]);
CREATE NONCLUSTERED INDEX [IX_OperationalGroup_CoachStaffAppointmentId] ON [coach].[OperationalGroup] ([CoachStaffAppointmentId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_GroupMembership_GroupId_PersonId_1] ON [coach].[GroupMembership] ([GroupId], [PersonId]) WHERE Status IN ('Pending','Active');
CREATE UNIQUE NONCLUSTERED INDEX [UX_GroupMembership_ApplicationId_2] ON [coach].[GroupMembership] ([ApplicationId]) WHERE ApplicationId IS NOT NULL AND Status = 'Active';
CREATE UNIQUE NONCLUSTERED INDEX [UX_GroupMembership_GroupId_NormalizedEmail_3] ON [coach].[GroupMembership] ([GroupId], [NormalizedEmail]) WHERE Status = 'Invited';
CREATE UNIQUE NONCLUSTERED INDEX [UX_GroupMembership_TokenHash_4] ON [coach].[GroupMembership] ([TokenHash]) WHERE TokenHash IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_GroupMembership_PersonId] ON [coach].[GroupMembership] ([PersonId]) WHERE Status = 'Active';
CREATE NONCLUSTERED INDEX [IX_GroupMembership_InvitedByPersonId] ON [coach].[GroupMembership] ([InvitedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_Assignment_PracticeVersionId] ON [task].[Assignment] ([PracticeVersionId]);
CREATE NONCLUSTERED INDEX [IX_Assignment_GroupId] ON [task].[Assignment] ([GroupId]);
CREATE NONCLUSTERED INDEX [IX_Assignment_AuthorPersonId] ON [task].[Assignment] ([AuthorPersonId]);
CREATE NONCLUSTERED INDEX [IX_AssignmentRecipient_PersonId_Status] ON [task].[AssignmentRecipient] ([PersonId], [Status]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_SubmissionAttempt_PracticeAttemptId_1] ON [task].[SubmissionAttempt] ([PracticeAttemptId]) WHERE PracticeAttemptId IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_SubmissionAttempt_FileId] ON [task].[SubmissionAttempt] ([FileId]);
CREATE NONCLUSTERED INDEX [IX_SubmissionAttempt_ReceivedByPersonId] ON [task].[SubmissionAttempt] ([ReceivedByPersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_ReviewDecision_SupersedesId_1] ON [task].[ReviewDecision] ([SupersedesId]) WHERE SupersedesId IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_ReviewDecision_AttemptId_2] ON [task].[ReviewDecision] ([AttemptId]) WHERE SupersedesId IS NULL;
CREATE NONCLUSTERED INDEX [IX_ReviewDecision_ReviewerPersonId] ON [task].[ReviewDecision] ([ReviewerPersonId]);
CREATE NONCLUSTERED INDEX [IX_OperationalReport_InitiativeId_Kind_PeriodEndDate] ON [task].[OperationalReport] ([InitiativeId], [Kind], [PeriodEndDate]);
CREATE NONCLUSTERED INDEX [IX_OperationalReport_ExperienceId_PeriodEndDate] ON [task].[OperationalReport] ([ExperienceId], [PeriodEndDate]) WHERE ExperienceId IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_OperationalReport_GroupId] ON [task].[OperationalReport] ([GroupId]);
CREATE NONCLUSTERED INDEX [IX_OperationalReport_IncludedInReportId] ON [task].[OperationalReport] ([IncludedInReportId]);
CREATE NONCLUSTERED INDEX [IX_OperationalReport_AuthorPersonId] ON [task].[OperationalReport] ([AuthorPersonId]);
CREATE NONCLUSTERED INDEX [IX_OperationalReport_ReviewedByPersonId] ON [task].[OperationalReport] ([ReviewedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_Session_InitiativeId_StartsAtUtc] ON [session].[Session] ([InitiativeId], [StartsAtUtc]) WHERE InitiativeId IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_Session_ExperienceId_StartsAtUtc] ON [session].[Session] ([ExperienceId], [StartsAtUtc]) WHERE ExperienceId IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_Session_MeetingAudiencePersonId] ON [session].[Session] ([MeetingAudiencePersonId]);
CREATE NONCLUSTERED INDEX [IX_Session_HostPersonId] ON [session].[Session] ([HostPersonId]);
CREATE NONCLUSTERED INDEX [IX_Session_HostStaffAppointmentId] ON [session].[Session] ([HostStaffAppointmentId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_SessionDuty_SessionId_StaffAppointmentId_1] ON [session].[SessionDuty] ([SessionId], [StaffAppointmentId]) WHERE Status = 'Active';
CREATE NONCLUSTERED INDEX [IX_SessionDuty_StaffAppointmentId] ON [session].[SessionDuty] ([StaffAppointmentId]);
CREATE NONCLUSTERED INDEX [IX_SessionDuty_AssignedByPersonId] ON [session].[SessionDuty] ([AssignedByPersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_SessionRegistration_SessionId_PersonId_1] ON [session].[SessionRegistration] ([SessionId], [PersonId]) WHERE Status IN ('Pending','Confirmed');
CREATE UNIQUE NONCLUSTERED INDEX [UX_SessionRegistration_CredentialHash_2] ON [session].[SessionRegistration] ([CredentialHash]) WHERE CredentialHash IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_SessionRegistration_SessionId_Mode] ON [session].[SessionRegistration] ([SessionId], [Mode]) WHERE Status IN ('Pending','Confirmed');
CREATE NONCLUSTERED INDEX [IX_SessionRegistration_PersonId] ON [session].[SessionRegistration] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_SessionRegistration_RegistrationResponseId] ON [session].[SessionRegistration] ([RegistrationResponseId]);
CREATE NONCLUSTERED INDEX [IX_Attendance_PersonId] ON [session].[Attendance] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_Attendance_RegistrationId] ON [session].[Attendance] ([RegistrationId]);
CREATE NONCLUSTERED INDEX [IX_Attendance_BookingId] ON [session].[Attendance] ([BookingId]);
CREATE NONCLUSTERED INDEX [IX_Attendance_RecordedByPersonId] ON [session].[Attendance] ([RecordedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_AbsenceExcuse_FileId] ON [session].[AbsenceExcuse] ([FileId]);
CREATE NONCLUSTERED INDEX [IX_AbsenceExcuse_RecommendedByPersonId] ON [session].[AbsenceExcuse] ([RecommendedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_AbsenceExcuse_DecidedByPersonId] ON [session].[AbsenceExcuse] ([DecidedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_AbsenceExcuse_PersonId] ON [session].[AbsenceExcuse] ([PersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_Completion_ApplicationId_1] ON [session].[Completion] ([ApplicationId]) WHERE ApplicationId IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_Completion_ProgramId_PersonId_2] ON [session].[Completion] ([ProgramId], [PersonId]) WHERE ProgramId IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_Completion_BookingId_3] ON [session].[Completion] ([BookingId]) WHERE BookingId IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_Completion_PersonId_Kind] ON [session].[Completion] ([PersonId], [Kind]);
CREATE NONCLUSTERED INDEX [IX_Completion_EvaluatorPersonId] ON [session].[Completion] ([EvaluatorPersonId]);
CREATE NONCLUSTERED INDEX [IX_Experience_OrganizationId] ON [provider].[Experience] ([OrganizationId]);
CREATE NONCLUSTERED INDEX [IX_Experience_CurrentRevisionId] ON [provider].[Experience] ([CurrentRevisionId]);
CREATE NONCLUSTERED INDEX [IX_Experience_InitiativeId] ON [provider].[Experience] ([InitiativeId]);
CREATE NONCLUSTERED INDEX [IX_ExperienceRevision_ParticipantFormVersionId] ON [provider].[ExperienceRevision] ([ParticipantFormVersionId]);
CREATE NONCLUSTERED INDEX [IX_ExperienceRevision_PublishedByPersonId] ON [provider].[ExperienceRevision] ([PublishedByPersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_ExperienceBooking_ExperienceId_PersonId_1] ON [provider].[ExperienceBooking] ([ExperienceId], [PersonId]) WHERE Status IN ('Pending','Queued','Offered','Confirmed');
CREATE UNIQUE NONCLUSTERED INDEX [UX_ExperienceBooking_CredentialHash_2] ON [provider].[ExperienceBooking] ([CredentialHash]) WHERE CredentialHash IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_ExperienceBooking_ExperienceId] ON [provider].[ExperienceBooking] ([ExperienceId]) WHERE Status IN ('Offered','Confirmed');
CREATE NONCLUSTERED INDEX [IX_ExperienceBooking_ExperienceId_QueuedAtUtc] ON [provider].[ExperienceBooking] ([ExperienceId], [QueuedAtUtc]) WHERE Status = 'Queued';
CREATE NONCLUSTERED INDEX [IX_ExperienceBooking_PersonId] ON [provider].[ExperienceBooking] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_ExperienceBooking_RevisionId] ON [provider].[ExperienceBooking] ([RevisionId]);
CREATE NONCLUSTERED INDEX [IX_ExperienceBooking_ParticipantResponseId] ON [provider].[ExperienceBooking] ([ParticipantResponseId]);
CREATE NONCLUSTERED INDEX [IX_ExperienceBooking_CohortId] ON [provider].[ExperienceBooking] ([CohortId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_ProviderCohort_JoinTokenHash_1] ON [provider].[ProviderCohort] ([JoinTokenHash]) WHERE JoinTokenHash IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_ProviderCohort_ExperienceId] ON [provider].[ProviderCohort] ([ExperienceId]);
CREATE NONCLUSTERED INDEX [IX_ProviderCohort_SupervisorAppointmentId] ON [provider].[ProviderCohort] ([SupervisorAppointmentId]);
CREATE NONCLUSTERED INDEX [IX_ProviderIncident_ExperienceId] ON [provider].[ProviderIncident] ([ExperienceId]);
CREATE NONCLUSTERED INDEX [IX_ProviderIncident_SessionId] ON [provider].[ProviderIncident] ([SessionId]);
CREATE NONCLUSTERED INDEX [IX_ProviderIncident_BookingId] ON [provider].[ProviderIncident] ([BookingId]);
CREATE NONCLUSTERED INDEX [IX_ProviderIncident_ReportedByPersonId] ON [provider].[ProviderIncident] ([ReportedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_ProviderIncident_FileId] ON [provider].[ProviderIncident] ([FileId]);
CREATE NONCLUSTERED INDEX [IX_Form_InitiativeId] ON [forms].[Form] ([InitiativeId]);
CREATE NONCLUSTERED INDEX [IX_Form_ExperienceId] ON [forms].[Form] ([ExperienceId]);
CREATE NONCLUSTERED INDEX [IX_Form_CurrentVersionId] ON [forms].[Form] ([CurrentVersionId]);
CREATE NONCLUSTERED INDEX [IX_FormVersion_PublishedByPersonId] ON [forms].[FormVersion] ([PublishedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_FormResponse_FormVersionId] ON [forms].[FormResponse] ([FormVersionId]) WHERE Status = 'Submitted';
CREATE NONCLUSTERED INDEX [IX_FormResponse_PersonId] ON [forms].[FormResponse] ([PersonId]);
CREATE NONCLUSTERED INDEX [IX_CompetitionJudgment_JudgePersonId] ON [forms].[CompetitionJudgment] ([JudgePersonId]);
CREATE NONCLUSTERED INDEX [IX_Post_PublishedAtUtc] ON [community].[Post] ([PublishedAtUtc]) WHERE Status = 'Published';
CREATE NONCLUSTERED INDEX [IX_Post_AuthorPersonId] ON [community].[Post] ([AuthorPersonId]);
CREATE NONCLUSTERED INDEX [IX_Post_ImageFileId] ON [community].[Post] ([ImageFileId]);
CREATE NONCLUSTERED INDEX [IX_Comment_PostId_CreatedAtUtc] ON [community].[Comment] ([PostId], [CreatedAtUtc]);
CREATE NONCLUSTERED INDEX [IX_Comment_AuthorPersonId] ON [community].[Comment] ([AuthorPersonId]);
CREATE NONCLUSTERED INDEX [IX_PostInteraction_PersonId] ON [community].[PostInteraction] ([PersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_ContentReport_PostId_ReporterPersonId_1] ON [community].[ContentReport] ([PostId], [ReporterPersonId]) WHERE PostId IS NOT NULL AND Status <> 'Resolved';
CREATE UNIQUE NONCLUSTERED INDEX [UX_ContentReport_CommentId_ReporterPersonId_2] ON [community].[ContentReport] ([CommentId], [ReporterPersonId]) WHERE CommentId IS NOT NULL AND Status <> 'Resolved';
CREATE NONCLUSTERED INDEX [IX_ContentReport_ResolvedByPersonId] ON [community].[ContentReport] ([ResolvedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_ContentReport_ReporterPersonId] ON [community].[ContentReport] ([ReporterPersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_PartnershipLink_InitiativeId_ProgramId_1] ON [partnership].[PartnershipLink] ([InitiativeId], [ProgramId]) WHERE ProgramId IS NOT NULL AND Status IN ('Requested','Accepted');
CREATE UNIQUE NONCLUSTERED INDEX [UX_PartnershipLink_InitiativeId_ExperienceId_2] ON [partnership].[PartnershipLink] ([InitiativeId], [ExperienceId]) WHERE ExperienceId IS NOT NULL AND Status IN ('Requested','Accepted');
CREATE NONCLUSTERED INDEX [IX_PartnershipLink_ProgramId] ON [partnership].[PartnershipLink] ([ProgramId]);
CREATE NONCLUSTERED INDEX [IX_PartnershipLink_ExperienceId] ON [partnership].[PartnershipLink] ([ExperienceId]);
CREATE NONCLUSTERED INDEX [IX_PartnershipLink_RequestedByPersonId] ON [partnership].[PartnershipLink] ([RequestedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_PartnershipLink_RespondedByPersonId] ON [partnership].[PartnershipLink] ([RespondedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_PartnershipLink_EndedByPersonId] ON [partnership].[PartnershipLink] ([EndedByPersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_ContentRelease_TargetCode_1] ON [governance].[ContentRelease] ([TargetCode]) WHERE Status = 'Draft';
CREATE NONCLUSTERED INDEX [IX_ContentRelease_PublishedByPersonId] ON [governance].[ContentRelease] ([PublishedByPersonId]);
CREATE NONCLUSTERED INDEX [IX_AuditEvent_ActorPersonId_AtUtc] ON [ops].[AuditEvent] ([ActorPersonId], [AtUtc]);
CREATE NONCLUSTERED INDEX [IX_AuditEvent_ResourceKind_ResourceId_AtUtc] ON [ops].[AuditEvent] ([ResourceKind], [ResourceId], [AtUtc]);
CREATE NONCLUSTERED INDEX [IX_Notification_RecipientPersonId_CreatedAtUtc] ON [ops].[Notification] ([RecipientPersonId], [CreatedAtUtc]) WHERE Status IN ('Ready','Read');
CREATE NONCLUSTERED INDEX [IX_Notification_EmailOutboxMessageId] ON [ops].[Notification] ([EmailOutboxMessageId]);
CREATE NONCLUSTERED INDEX [IX_OutboxMessage_NextAttemptAtUtc] ON [ops].[OutboxMessage] ([NextAttemptAtUtc]) WHERE Status = 'Pending';
CREATE NONCLUSTERED INDEX [IX_SecureFile_OwnerPersonId] ON [files].[SecureFile] ([OwnerPersonId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_Subscription_StripeSubscriptionId_1] ON [billing].[Subscription] ([StripeSubscriptionId]) WHERE StripeSubscriptionId IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_Subscription_StripeCheckoutSessionId_2] ON [billing].[Subscription] ([StripeCheckoutSessionId]) WHERE StripeCheckoutSessionId IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_Subscription_PersonId_3] ON [billing].[Subscription] ([PersonId]) WHERE OrganizationId IS NULL AND Status IN ('Pending','Incomplete','Active','PastDue','Unpaid','Paused');
CREATE UNIQUE NONCLUSTERED INDEX [UX_Subscription_OrganizationId_4] ON [billing].[Subscription] ([OrganizationId]) WHERE OrganizationId IS NOT NULL AND Status IN ('Pending','Incomplete','Active','PastDue','Unpaid','Paused');
CREATE NONCLUSTERED INDEX [IX_Subscription_PersonId_CreatedAtUtc] ON [billing].[Subscription] ([PersonId], [CreatedAtUtc]);
CREATE NONCLUSTERED INDEX [IX_Subscription_OrganizationId_CreatedAtUtc] ON [billing].[Subscription] ([OrganizationId], [CreatedAtUtc]);
CREATE NONCLUSTERED INDEX [IX_Subscription_StripeCustomerId] ON [billing].[Subscription] ([StripeCustomerId]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_Payment_StripeInvoiceId_1] ON [billing].[Payment] ([StripeInvoiceId]) WHERE StripeInvoiceId IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_Payment_IdempotencyKey_2] ON [billing].[Payment] ([IdempotencyKey]) WHERE IdempotencyKey IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_Payment_ProviderMessageId_3] ON [billing].[Payment] ([ProviderMessageId]) WHERE ProviderMessageId IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_Payment_SubscriptionId_4] ON [billing].[Payment] ([SubscriptionId]) WHERE Status = 'Pending';
CREATE NONCLUSTERED INDEX [IX_Payment_SubscriptionId_InvoiceCreatedAtUtc] ON [billing].[Payment] ([SubscriptionId], [InvoiceCreatedAtUtc]);
CREATE NONCLUSTERED INDEX [IX_Payment_Status_PaidAtUtc] ON [billing].[Payment] ([Status], [PaidAtUtc]);
CREATE NONCLUSTERED INDEX [IX_WebhookEvent_Status_ReceivedAtUtc] ON [billing].[WebhookEvent] ([Status], [ReceivedAtUtc]);
CREATE UNIQUE NONCLUSTERED INDEX [UX_UsageCounter_PersonId_Metric_PeriodStart_1] ON [billing].[UsageCounter] ([PersonId], [Metric], [PeriodStart]) WHERE PersonId IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [UX_UsageCounter_OrganizationId_Metric_PeriodStart_2] ON [billing].[UsageCounter] ([OrganizationId], [Metric], [PeriodStart]) WHERE OrganizationId IS NOT NULL;
CREATE NONCLUSTERED INDEX [IX_PushSubscription_PersonId] ON [ops].[PushSubscription] ([PersonId]);
GO

-- 2.5 Insert-only history. The application role may read and write everything except UPDATE/DELETE on these tables (no triggers).
IF DATABASE_PRINCIPAL_ID(N'ds_app') IS NULL CREATE ROLE [ds_app];
GO
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[iam] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[org] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[personal] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[lab] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[recovery] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[activity] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[shield] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[institution] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[coach] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[task] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[session] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[provider] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[forms] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[community] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[partnership] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[governance] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[ops] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[files] TO [ds_app];
GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[billing] TO [ds_app];
DENY UPDATE, DELETE ON [ops].[AuditEvent] TO [ds_app];
DENY UPDATE, DELETE ON [iam].[ConsentRecord] TO [ds_app];
DENY UPDATE, DELETE ON [forms].[FormVersion] TO [ds_app];
DENY UPDATE, DELETE ON [activity].[PracticeVersion] TO [ds_app];
DENY UPDATE, DELETE ON [provider].[ExperienceRevision] TO [ds_app];
DENY UPDATE, DELETE ON [institution].[InitiativeRevision] TO [ds_app];
DENY UPDATE, DELETE ON [shield].[BrowserUsagePeriod] TO [ds_app];
DENY UPDATE, DELETE ON [task].[SubmissionAttempt] TO [ds_app];
GRANT UPDATE ON [task].[SubmissionAttempt] ([ReceivedAtUtc], [ReceivedByPersonId], [ReceiptNotes]) TO [ds_app];
DENY INSERT, UPDATE, DELETE ON [coach].[CoachProgram] TO [ds_app];
DENY INSERT, UPDATE, DELETE ON [partnership].[PartnershipLink] TO [ds_app];
IF DATABASE_PRINCIPAL_ID(N'ds_app_demo') IS NULL CREATE USER [ds_app_demo] WITHOUT LOGIN;
IF IS_ROLEMEMBER(N'ds_app', N'ds_app_demo') <> 1 ALTER ROLE [ds_app] ADD MEMBER [ds_app_demo];
GO


-- PART 3 ---------------------------------------------------------------------------------------------
/*=====================================================================================================
  ############  DEMO ONLY -- FICTIONAL DATA  ############
  Everything below is invented for a university demonstration. Names are fictional, e-mails use example.com,
  no real person, secret or credential is included. PasswordHash is NULL for every account on purpose
  (the application's ASP.NET Core PasswordHasher output cannot be produced in T-SQL), so none can sign in.
  The whole seed runs in ONE transaction: if any statement fails nothing is inserted.
=====================================================================================================*/

SET NOCOUNT ON;
SET XACT_ABORT ON;
GO
BEGIN TRY
BEGIN TRANSACTION;

DECLARE @now datetime2(3) = SYSUTCDATETIME();

------------------------------------------------------------------------------------------------------
-- 3.1 People (one identity each; roles come from the rows that reference the person)
------------------------------------------------------------------------------------------------------
INSERT iam.Person (DisplayName, NormalizedEmail, EmailVerifiedAtUtc, IndividualEnabledAtUtc, PlatformRole) VALUES
 (N'Layla Demo (Individual)',        N'layla.demo@example.com',     DATEADD(DAY,-60,@now), DATEADD(DAY,-60,@now), NULL),
 (N'Omar Demo (Student)',            N'omar.student@example.com',   DATEADD(DAY,-35,@now), NULL, NULL),
 (N'Noor Demo (Student)',            N'noor.student@example.com',   DATEADD(DAY,-35,@now), NULL, NULL),
 (N'Kareem Demo (Student)',          N'kareem.student@example.com', DATEADD(DAY,-35,@now), NULL, NULL),
 (N'Faris Demo (Student)',           N'faris.student@example.com',  DATEADD(DAY,-34,@now), NULL, NULL),
 (N'Huda Demo (Student)',            N'huda.student@example.com',   DATEADD(DAY,-34,@now), NULL, NULL),
 (N'Sami Demo (Student)',            N'sami.student@example.com',   DATEADD(DAY,-3,@now),  NULL, NULL),
 (N'Tariq Demo (Student)',           N'tariq.student@example.com',  DATEADD(DAY,-33,@now), NULL, NULL),
 (N'Rania Demo (Coach)',             N'rania.coach@example.com',    DATEADD(DAY,-90,@now), NULL, NULL),
 (N'Salim Demo (Institution rep)',   N'salim.rep@example.com',      DATEADD(DAY,-90,@now), NULL, NULL),
 (N'Mona Demo (Supervisor)',         N'mona.supervisor@example.com',DATEADD(DAY,-80,@now), NULL, NULL),
 (N'Yusuf Demo (Outdoor activity rep)',      N'yusuf.provider@example.com', DATEADD(DAY,-90,@now), NULL, NULL),
 (N'Dana Demo (Outdoor activity supervisor)',N'dana.provider@example.com',  DATEADD(DAY,-70,@now), NULL, NULL),
 (N'Zaid Demo (New Individual)',     N'zaid.new@example.com',       DATEADD(DAY,-1,@now),  DATEADD(DAY,-1,@now), NULL),
 (N'Ada Demo (Platform admin)',      N'admin.demo@example.com',     DATEADD(DAY,-200,@now),NULL, N'Admin'),
 (N'Mira Demo (Moderator)',          N'mira.moderator@example.com', DATEADD(DAY,-200,@now),NULL, N'Moderator');

DECLARE @layla bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'layla.demo@example.com');
DECLARE @omar  bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'omar.student@example.com');
DECLARE @noor  bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'noor.student@example.com');
DECLARE @kareem bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'kareem.student@example.com');
DECLARE @faris bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'faris.student@example.com');
DECLARE @huda  bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'huda.student@example.com');
DECLARE @sami  bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'sami.student@example.com');
DECLARE @tariq bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'tariq.student@example.com');
DECLARE @rania bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'rania.coach@example.com');
DECLARE @salim bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'salim.rep@example.com');
DECLARE @mona  bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'mona.supervisor@example.com');
DECLARE @yusuf bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'yusuf.provider@example.com');
DECLARE @dana  bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'dana.provider@example.com');
DECLARE @admin bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'admin.demo@example.com');
DECLARE @mira  bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'mira.moderator@example.com');
DECLARE @zaid  bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'zaid.new@example.com');

-- Consent history (insert-only) and an e-mail invitation code for a person who has not registered yet
INSERT iam.ConsentRecord (PersonId, PurposeCode, NoticeVersion, Decision, DecidedAtUtc) VALUES
 (@layla, N'privacy.notice',   N'notice-2027-01', N'Accepted',  DATEADD(DAY,-60,@now)),
 (@layla, N'shield.telemetry', N'notice-2027-01', N'Accepted',  DATEADD(DAY,-40,@now)),
 (@layla, N'community.showcase', N'notice-2027-01', N'Accepted',  DATEADD(DAY,-30,@now)),
 (@layla, N'community.showcase', N'notice-2027-01', N'Withdrawn', DATEADD(DAY,-10,@now)),
 (@omar,  N'privacy.notice',   N'notice-2027-01', N'Accepted',  DATEADD(DAY,-35,@now));
INSERT iam.OtpChallenge (NormalizedEmail, Purpose, CodeHash, ExpiresAtUtc, Status)
VALUES (N'sara.invitee@example.com', N'Invitation', HASHBYTES('SHA2_512', N'demo-only-otp-1'), DATEADD(DAY,2,@now), N'Issued');

------------------------------------------------------------------------------------------------------
-- 3.2 Organizations, representatives, verification, files
------------------------------------------------------------------------------------------------------
INSERT org.Organization (Kind, Name, CountryCode, Status, HeadquartersCity, OfficialContactEmail, ProfileJson, SettingsJson) VALUES
 (N'Institution', N'Example Youth University', N'EG', N'Verified', N'Cairo',  N'contact@example.com', N'{"website":"https://example.com/youth-university","about":"Fictional institution for the demo"}', N'{"defaultCapacity":30}'),
 (N'Institution', N'Example Outdoor Camps',    N'EG', N'Verified', N'Dahab',  N'camps@example.com',   N'{"website":"https://example.com/outdoor-camps"}', NULL);
DECLARE @inst bigint = (SELECT Id FROM org.Organization WHERE Kind = N'Institution' AND Name = N'Example Youth University');
DECLARE @prov bigint = (SELECT Id FROM org.Organization WHERE Kind = N'Institution' AND Name = N'Example Outdoor Camps');

INSERT org.OrganizationMember (OrganizationId, PersonId, GrantedByPersonId, GrantedAtUtc) VALUES
 (@inst, @salim, @admin, DATEADD(DAY,-90,@now)),
 (@prov, @yusuf, @admin, DATEADD(DAY,-90,@now));

INSERT files.SecureFile (OwnerPersonId, Purpose, ObjectKey, MimeType, Bytes, Status) VALUES
 (@salim, N'VerificationEvidence', N'demo/verification/institution-letter.pdf', N'application/pdf', 48210, N'Available'),
 (@noor,  N'ExcuseAttachment',     N'demo/excuses/noor-medical-note.pdf',       N'application/pdf', 20311, N'Available');
DECLARE @fileVerif bigint = (SELECT Id FROM files.SecureFile WHERE ObjectKey = N'demo/verification/institution-letter.pdf');
DECLARE @fileExcuse bigint = (SELECT Id FROM files.SecureFile WHERE ObjectKey = N'demo/excuses/noor-medical-note.pdf');

INSERT org.VerificationCase (Kind, OrganizationId, ApplicantPersonId, ClaimJson, SubmittedAtUtc, Status, EvidenceFileId, DecidedByPersonId, DecidedAtUtc, DecisionReason, MessagesJson) VALUES
 (N'Institution', @inst, @salim, N'{"name":"Example Youth University","role":"Dean of student affairs"}', DATEADD(DAY,-95,@now), N'Approved', @fileVerif, @admin, DATEADD(DAY,-92,@now), N'Documents match the claim.',
   N'[{"actor":"admin","text":"Please attach the registration letter.","atUtc":"2000-01-01T00:00:00Z"},{"actor":"applicant","text":"Attached.","atUtc":"2000-01-02T00:00:00Z"}]'),
 (N'Institution', @prov, @yusuf, N'{"name":"Example Outdoor Camps","licence":"DEMO-0001"}',          DATEADD(DAY,-95,@now), N'Approved', NULL, @admin, DATEADD(DAY,-93,@now), N'Licence verified (demo).', NULL),
 (N'Coach',       NULL,  @rania, -- legacy history: v4.1 removed the Coach application queue
 N'{"credentials":"Certified habit coach (fictional)","years":6}',   DATEADD(DAY,-94,@now), N'Approved', NULL, @admin, DATEADD(DAY,-91,@now), N'Credentials accepted (demo).', NULL);

------------------------------------------------------------------------------------------------------
-- 3.3 Content catalog: practices (with versions), Lab instruments, Garden rules
------------------------------------------------------------------------------------------------------
INSERT activity.PracticeDefinition (Code, PracticeType, Title, Status) VALUES
 (N'depth-focus-01',     N'DepthPractice',   N'Depth Focus Block',     N'Published'),
 (N'listening-recall-01',N'ListeningRecall', N'Listening Recall',      N'Published');
DECLARE @pdDepth bigint = (SELECT Id FROM activity.PracticeDefinition WHERE Code = N'depth-focus-01');
DECLARE @pdListen bigint = (SELECT Id FROM activity.PracticeDefinition WHERE Code = N'listening-recall-01');
INSERT activity.PracticeVersion (DefinitionId, VersionNo, ContentRef, ContentJson, DifficultyTier, EstimatedMinutes, EvidenceTier, ValidationVersion, RulesJson, PublishedAtUtc) VALUES
 (@pdDepth,  1, N'content/depth-focus/v1',  N'{"prompt":"Work on one task for 10 minutes without switching.","minutes":10}', 1, 10, N'BrowserObserved', N'rules-1', N'{"minFocusedSeconds":480}', DATEADD(DAY,-120,@now)),
 (@pdDepth,  2, N'content/depth-focus/v2',  N'{"prompt":"Work on one task for 15 minutes without switching.","minutes":15}', 2, 15, N'BrowserObserved', N'rules-1', N'{"minFocusedSeconds":720}', DATEADD(DAY,-40,@now)),
 (@pdListen, 1, N'content/listening-recall/v1', N'{"prompt":"Listen to a 3 minute clip then answer 5 questions."}',            1, 8,  N'SystemScored',    N'rules-1', N'{"passScore":3}', DATEADD(DAY,-120,@now));
DECLARE @pvDepth1 bigint = (SELECT Id FROM activity.PracticeVersion WHERE DefinitionId = @pdDepth AND VersionNo = 1);
DECLARE @pvDepth2 bigint = (SELECT Id FROM activity.PracticeVersion WHERE DefinitionId = @pdDepth AND VersionNo = 2);
DECLARE @pvListen1 bigint = (SELECT Id FROM activity.PracticeVersion WHERE DefinitionId = @pdListen AND VersionNo = 1);

INSERT lab.InstrumentVersion (InstrumentCode, VersionNo, Title, ContentRef, ContentJson, ProtocolVersion, ScoringVersion, ComparabilityGroup, Status, PublishedAtUtc) VALUES
 (N'DigitalHabits',      1, N'Digital Habits Check',      N'content/lab/digital-habits/v1',     N'{"items":12}',  N'protocol-1', N'scoring-1', N'dh-v1', N'Published', DATEADD(DAY,-150,@now)),
 (N'SustainedAttention', 1, N'Sustained Attention Task',  N'content/lab/sustained/v1',          N'{"trials":120}',N'protocol-1', N'scoring-1', N'sa-v1', N'Published', DATEADD(DAY,-150,@now)),
 (N'InhibitoryControl',  1, N'Inhibitory Control Task',   N'content/lab/inhibitory/v1',         N'{"trials":80}', N'protocol-1', N'scoring-1', N'ic-v1', N'Published', DATEADD(DAY,-150,@now)),
 (N'DepthChallenge',     1, N'Depth Challenge',           N'content/lab/depth/v1',              N'{"minutes":10}',N'protocol-1', N'scoring-1', N'dc-v1', N'Published', DATEADD(DAY,-150,@now));

INSERT governance.ContentRelease (TargetCode, VersionNo, PayloadJson, Status, PublishedByPersonId, PublishedAtUtc) VALUES
 (N'garden.rules', 1, N'{"practice":{"validPerDay":1,"points":3},"routine":{"doneDayPoints":1,"weeklyCap":5},"weeklyReview":{"points":5},"attendance":{"points":4},"thresholds":[0,10,25,50,90]}', N'Published', @admin, DATEADD(DAY,-100,@now));

------------------------------------------------------------------------------------------------------
-- 3.4 Individual user: profile, Lab attempts, recovery cycle and plan, practice, routines, Shield
------------------------------------------------------------------------------------------------------
INSERT personal.IndividualProfile (PersonId, PreferredTimeZone, GoalCode, SetupAnswersJson, SetupAnswersVersion, PreferencesJson, OnboardingStage, JourneyStartedAtUtc, OnboardingCompletedAtUtc, ShieldSettingsJson)
VALUES (@layla, N'Africa/Cairo', N'reduce-doomscrolling', N'{"screenHoursPerDay":6,"mainDistraction":"video"}', 1, N'{"reminders":"evening"}', N'Activated', DATEADD(DAY,-58,@now), DATEADD(DAY,-57,@now), N'{"consentNotice":"notice-2027-01","blockSites":["video","social"]}');

DECLARE @wk nvarchar(40) = N'2027-W03';
INSERT lab.AssessmentAttempt (PersonId, InstrumentVersionId, InstrumentCode, Kind, Status, StartedAtUtc, LastSavedAtUtc, FinishedAtUtc, ValidityCode, ScoringVersion, PrimaryScore, ScoresJson, ResponsesJson)
SELECT @layla, iv.Id, iv.InstrumentCode, N'Baseline', N'Valid', DATEADD(DAY,-58,@now), DATEADD(DAY,-58,@now), DATEADD(DAY,-58,@now), N'Valid', iv.ScoringVersion,
       CASE iv.InstrumentCode WHEN N'DigitalHabits' THEN 61.5 WHEN N'SustainedAttention' THEN 72.0 WHEN N'InhibitoryControl' THEN 68.25 ELSE 55.0 END,
       N'{"primary":"see PrimaryScore","subscores":{"a":0.6,"b":0.7}}', N'{"answered":12,"completed":true}'
FROM lab.InstrumentVersion iv;
INSERT lab.AssessmentAttempt (PersonId, InstrumentVersionId, InstrumentCode, Kind, Status, StartedAtUtc, FinishedAtUtc, ValidityCode, WindowKey, ScoringVersion, PrimaryScore, ScoresJson, ResponsesJson)
SELECT @layla, iv.Id, iv.InstrumentCode, N'Official', N'Valid', DATEADD(DAY,-8,@now), DATEADD(DAY,-8,@now), N'Valid', @wk, iv.ScoringVersion, 66.0, N'{"primary":66.0}', N'{"answered":12,"completed":true}'
FROM lab.InstrumentVersion iv WHERE iv.InstrumentCode = N'DigitalHabits';
UPDATE personal.IndividualProfile SET LastAssessmentAttemptId = (SELECT TOP (1) Id FROM lab.AssessmentAttempt WHERE PersonId = @layla ORDER BY StartedAtUtc DESC, Id DESC) WHERE PersonId = @layla;

INSERT personal.IndividualProfile (PersonId, PreferredTimeZone, GoalCode, SetupAnswersJson, SetupAnswersVersion, OnboardingStage, JourneyStartedAtUtc, OnboardingCompletedAtUtc)
VALUES (@zaid, N'Asia/Amman', N'reduce-scrolling',
 N'{"change":"reduce-scrolling","apps":["instagram","youtube"],"dailyScroll":"120-240","moments":"before-bed","makeTimeFor":["walking-sports","reading-learning"],"dailyMinutes":"10"}', 2,
 N'Home', DATEADD(DAY,-1,@now), DATEADD(DAY,-1,@now));
INSERT recovery.RecoveryCycle (PersonId, CycleNo, PolicyVersion, TimeZoneId, Kind, Status)
VALUES (@zaid, 1, N'policy-1', N'Asia/Amman', N'Standard', N'Preview');
INSERT recovery.PlanRevision (CycleId, RevisionNo, ChangeKind, GoalCode, PolicyVersion, EffectiveFromLocalDate, Reason, PlanJson, Status)
VALUES ((SELECT Id FROM recovery.RecoveryCycle WHERE PersonId = @zaid AND CycleNo = 1), 1, N'Initial', N'reduce-scrolling', N'policy-1', CAST(@now AS date),
 N'Preliminary Week 1 plan from the six setup answers; waiting for the person to activate it.',
 N'{"source":"quick-setup-v2","week":1,"days":3,"minutes":10,"commitment":{"title":"A 10-minute walk or some movement"}}', N'Draft');

INSERT recovery.RecoveryCycle (PersonId, CycleNo, PolicyVersion, TimeZoneId, Kind, Status, StartLocalDate, EndLocalDate, ActivatedAtUtc)
VALUES (@layla, 1, N'policy-1', N'Africa/Cairo', N'Standard', N'Active', CAST(DATEADD(DAY,-56,@now) AS date), CAST(DATEADD(DAY,28,@now) AS date), DATEADD(DAY,-56,@now));
DECLARE @cycle bigint = (SELECT Id FROM recovery.RecoveryCycle WHERE PersonId = @layla AND CycleNo = 1);
INSERT recovery.PlanRevision (CycleId, RevisionNo, ChangeKind, GoalCode, PolicyVersion, EffectiveFromLocalDate, Reason, PlanJson, Status, AcceptedAtUtc) VALUES
 (@cycle, 1, N'Initial',      N'reduce-doomscrolling', N'policy-1', CAST(DATEADD(DAY,-56,@now) AS date), N'Initial plan accepted at activation.', N'{"practicesPerWeek":4,"routinesPerWeek":5,"weeklyReviewDay":"Sunday"}', N'Superseded', DATEADD(DAY,-56,@now)),
 (@cycle, 2, N'WeeklyReview', N'reduce-doomscrolling', N'policy-1', CAST(DATEADD(DAY,-49,@now) AS date), N'Weekly review: load kept, schedule moved to evenings.', N'{"practicesPerWeek":4,"routinesPerWeek":5,"weeklyReviewDay":"Sunday","evening":true}', N'Accepted', DATEADD(DAY,-49,@now));
DECLARE @plan2 bigint = (SELECT Id FROM recovery.PlanRevision WHERE CycleId = @cycle AND RevisionNo = 2);
DECLARE @plan1 bigint = (SELECT Id FROM recovery.PlanRevision WHERE CycleId = @cycle AND RevisionNo = 1);
INSERT recovery.WeeklyReview (CycleId, WeekNo, DecisionCode, ReviewedAtUtc, ResultingRevisionId, ManageabilityCode, FitCode, ReportedPhoneMinutesPerDay)
VALUES (@cycle, 1, N'Adjust', DATEADD(DAY,-49,@now), @plan2, N'manageable', N'good-fit', 320);

INSERT activity.OfflineRoutine (PersonId, Title, Hint, ScheduleRuleJson, IsInitialCommitment) VALUES
 (@layla, N'Evening walk without phone', N'Leave the phone at home for 20 minutes.', N'{"days":["Mon","Wed","Fri","Sun"],"time":"18:30"}', 1);
DECLARE @routine bigint = (SELECT Id FROM activity.OfflineRoutine WHERE PersonId = @layla);
INSERT activity.RoutineCheckIn (RoutineId, PersonId, LocalDate, State, RecordedAtUtc) VALUES
 (@routine, @layla, CAST(DATEADD(DAY,-3,@now) AS date), N'Done',    DATEADD(DAY,-3,@now)),
 (@routine, @layla, CAST(DATEADD(DAY,-2,@now) AS date), N'Skipped', DATEADD(DAY,-2,@now)),
 (@routine, @layla, CAST(DATEADD(DAY,-1,@now) AS date), N'Done',    DATEADD(DAY,-1,@now));

-- A planned practice: action -> attempt -> link back (the two rows point at each other)
INSERT recovery.ScheduledAction (CycleId, PersonId, PlanRevisionId, ActionKind, LocalDate, PracticeVersionId, Status)
VALUES (@cycle, @layla, @plan2, N'Practice', CAST(DATEADD(DAY,-1,@now) AS date), @pvDepth2, N'Due');
DECLARE @act1 bigint = SCOPE_IDENTITY();
INSERT recovery.ScheduledAction (CycleId, PersonId, PlanRevisionId, ActionKind, LocalDate, RoutineId, Status)
VALUES (@cycle, @layla, @plan2, N'Routine', CAST(DATEADD(DAY,1,@now) AS date), @routine, N'Due');
INSERT recovery.ScheduledAction (CycleId, PersonId, PlanRevisionId, ActionKind, LocalDate, Status, IsOptional)
VALUES (@cycle, @layla, @plan2, N'WeeklyReview', CAST(DATEADD(DAY,3,@now) AS date), N'Due', 0);
INSERT activity.PracticeAttempt (PersonId, PracticeVersionId, Source, ScheduledActionId, Status, Valid, OutcomeCode, ScoreValue, StartedAtUtc, EndedAtUtc, Title, ResultingTier, ProgressionOutcome)
VALUES (@layla, @pvDepth2, N'Plan', @act1, N'Completed', 1, N'valid', 88.5, DATEADD(HOUR,-26,@now), DATEADD(HOUR,-26,DATEADD(MINUTE,16,@now)), N'Depth Focus Block', 2, N'Stayed');
DECLARE @att1 bigint = SCOPE_IDENTITY();
UPDATE recovery.ScheduledAction SET Status = N'Completed', CompletedAttemptId = @att1 WHERE Id = @act1;
INSERT activity.PracticeAttempt (PersonId, PracticeVersionId, Source, Status, Valid, OutcomeCode, ScoreValue, StartedAtUtc, EndedAtUtc, Title, ResultingTier, ProgressionOutcome)
VALUES (@layla, @pvListen1, N'OnDemand', N'Completed', 1, N'valid', 4.0, DATEADD(DAY,-4,@now), DATEADD(DAY,-4,DATEADD(MINUTE,8,@now)), N'Listening Recall', 1, N'Advanced');

-- Digital Shield: paired browser extension, a protection session, two daily usage batches
INSERT shield.ExtensionInstallation (PersonId, InstallationPublicId, BrowserCode, ExtensionVersion, SyncKeyHash, PairedAtUtc, LastSeenAtUtc)
VALUES (@layla, NEWID(), N'chromium', N'1.0.0-demo', HASHBYTES('SHA2_512', N'demo-only-sync-key'), DATEADD(DAY,-40,@now), DATEADD(MINUTE,-5,@now));
DECLARE @inst1 bigint = (SELECT Id FROM shield.ExtensionInstallation WHERE PersonId = @layla);
INSERT shield.ProtectionSession (PersonId, InstallationId, DomainCodesJson, StartedAtUtc, EndsAtUtc, Status, LockMode, EndedAtUtc)
VALUES (@layla, @inst1, N'["video","social"]', DATEADD(DAY,-2,@now), DATEADD(DAY,-2,DATEADD(MINUTE,45,@now)), N'Expired', N'Standard', DATEADD(DAY,-2,DATEADD(MINUTE,45,@now)));
INSERT shield.BrowserUsagePeriod (PersonId, InstallationId, LocalDate, TimeZoneId, ObservedSeconds, CoverageSeconds, SequenceNo, ReceivedAtUtc, DomainsJson) VALUES
 (@layla, @inst1, CAST(DATEADD(DAY,-2,@now) AS date), N'Africa/Cairo', 7200, 28800, 1, DATEADD(DAY,-2,@now), N'[{"d":"video","s":3600},{"d":"social","s":2400},{"d":"news","s":1200}]'),
 (@layla, @inst1, CAST(DATEADD(DAY,-1,@now) AS date), N'Africa/Cairo', 5400, 27000, 2, DATEADD(DAY,-1,@now), N'[{"d":"video","s":2400},{"d":"social","s":1800},{"d":"news","s":1200}]');

------------------------------------------------------------------------------------------------------
-- 3.5 Initiative (institution): forms, published terms, staff
------------------------------------------------------------------------------------------------------
INSERT institution.Initiative (InstitutionId, Status) VALUES (@inst, N'Draft');
DECLARE @ini bigint = SCOPE_IDENTITY();

-- registration form (version published first, because the initiative's terms reference it)
INSERT forms.Form (Purpose, Title, InitiativeId, Status) VALUES (N'Registration', N'Focus Camp registration form', @ini, N'Draft');
DECLARE @frmReg bigint = SCOPE_IDENTITY();
INSERT forms.FormVersion (FormId, VersionNo, ConsentNoticeVersion, OpensAtUtc, ClosesAtUtc, AllowMultipleResponses, PublishedByPersonId, PublishedAtUtc, DefinitionJson)
VALUES (@frmReg, 1, N'notice-2027-01', DATEADD(DAY,-45,@now), DATEADD(DAY,10,@now), 0, @salim, DATEADD(DAY,-45,@now),
 N'{"questions":[{"key":"q1","type":"single","prompt":"Why do you want to join?","required":true,"options":[{"code":"a","label":"Focus"},{"code":"b","label":"Habits"},{"code":"c","label":"Curiosity"}]},{"key":"q2","type":"text","prompt":"Anything we should know?","required":false}]}');
DECLARE @frmRegV bigint = SCOPE_IDENTITY();
UPDATE forms.Form SET Status = N'Published', CurrentVersionId = @frmRegV WHERE Id = @frmReg;

DECLARE @iniStart datetime2(3) = DATEADD(DAY,-14,@now);
INSERT institution.InitiativeRevision (InitiativeId, RevisionNo, ChangeKind, Title, Summary, TopicCode, OperatingMode, ParticipationMode, AudienceCode, Capacity, WaitlistEnabled, OfferHoldHours, ApplicationOpensAtUtc, ApplicationClosesAtUtc, TimeZoneId, StartsAtUtc, EndsAtUtc, CostKind, ConsentNoticeVersion, CompletionPolicyRef, RegistrationFormVersionId, PublishedSnapshotJson, PublishedByPersonId, PublishedAtUtc)
VALUES (@ini, 1, N'Publish', N'Focus Camp (Demo)', N'Eight weeks of structured focus practice for university students.', N'focus', N'Structured', N'Hybrid', N'university-students', 4, 1, 24,
        DATEADD(DAY,-45,@now), DATEADD(DAY,10,@now), N'Africa/Cairo', @iniStart, DATEADD(DAY,42,@now), N'Free', N'notice-2027-01', N'completion/attendance-80', @frmRegV,
        N'{"title":"Focus Camp (Demo)","capacity":4,"waitlist":true}', @salim, DATEADD(DAY,-45,@now));
DECLARE @iniRev bigint = SCOPE_IDENTITY();
UPDATE institution.Initiative SET Status = N'Published', CurrentRevisionId = @iniRev, FirstPublishedAtUtc = DATEADD(DAY,-45,@now) WHERE Id = @ini;

-- staff: one coach and one supervisor, both invited by the representative and accepted
INSERT org.StaffAppointment (InitiativeId, Role, Status, NormalizedEmail, TokenHash, ExpiresAtUtc, InvitedByPersonId, InvitedAtUtc, PersonId, AcceptedAtUtc) VALUES
 (@ini, N'Coach',      N'Active', N'rania.coach@example.com',      HASHBYTES('SHA2_512', N'demo-only-staff-token-1'), DATEADD(DAY,-40,@now), @salim, DATEADD(DAY,-44,@now), @rania, DATEADD(DAY,-43,@now)),
 (@ini, N'Supervisor', N'Active', N'mona.supervisor@example.com',  HASHBYTES('SHA2_512', N'demo-only-staff-token-2'), DATEADD(DAY,-40,@now), @salim, DATEADD(DAY,-44,@now), @mona,  DATEADD(DAY,-43,@now));
DECLARE @apptCoach bigint = (SELECT Id FROM org.StaffAppointment WHERE InitiativeId = @ini AND Role = N'Coach');
DECLARE @apptSup   bigint = (SELECT Id FROM org.StaffAppointment WHERE InitiativeId = @ini AND Role = N'Supervisor');

------------------------------------------------------------------------------------------------------
-- 3.6 Applications and memberships (capacity 4: Accepted 2 + Suspended 1 + Offered 1 = 4 seats used)
------------------------------------------------------------------------------------------------------
-- survey + registration responses
INSERT forms.FormResponse (FormVersionId, PersonId, ResponseNo, Status, ConsentAtUtc, SubmittedAtUtc, AnswersJson) VALUES
 (@frmRegV, @omar,  1, N'Submitted', DATEADD(DAY,-35,@now), DATEADD(DAY,-35,@now), N'{"q1":{"choice":["a"]},"q2":{"text":"Excited to start."}}'),
 (@frmRegV, @noor,  1, N'Submitted', DATEADD(DAY,-35,@now), DATEADD(DAY,-35,@now), N'{"q1":{"choice":["b"]}}'),
 (@frmRegV, @huda,  1, N'Submitted', DATEADD(DAY,-4,@now),  DATEADD(DAY,-4,@now),  N'{"q1":{"choice":["c"]}}');
DECLARE @rOmar bigint = (SELECT Id FROM forms.FormResponse WHERE FormVersionId = @frmRegV AND PersonId = @omar);
DECLARE @rNoor bigint = (SELECT Id FROM forms.FormResponse WHERE FormVersionId = @frmRegV AND PersonId = @noor);
DECLARE @rHuda bigint = (SELECT Id FROM forms.FormResponse WHERE FormVersionId = @frmRegV AND PersonId = @huda);

INSERT institution.InitiativeApplication (InitiativeId, PersonId, AttemptNo, TermsRevisionId, RegistrationResponseId, Status, ParticipationMode, SubmittedAtUtc, ConsentAtUtc, QueuedAtUtc, OfferedAtUtc, OfferExpiresAtUtc, AcceptedAtUtc, WithdrawalCutoffAtUtc, EndedAtUtc, EndReason) VALUES
 (@ini, @omar,   1, @iniRev, @rOmar, N'Accepted',  N'InPerson', DATEADD(DAY,-35,@now), DATEADD(DAY,-35,@now), NULL, NULL, NULL, DATEADD(DAY,-33,@now), DATEADD(HOUR,-120,@iniStart), NULL, NULL),
 (@ini, @noor,   1, @iniRev, @rNoor, N'Accepted',  N'Online',   DATEADD(DAY,-35,@now), DATEADD(DAY,-35,@now), NULL, NULL, NULL, DATEADD(DAY,-33,@now), DATEADD(HOUR,-120,@iniStart), NULL, NULL),
 (@ini, @kareem, 1, @iniRev, NULL,   N'Suspended', N'Online',   DATEADD(DAY,-35,@now), DATEADD(DAY,-35,@now), NULL, NULL, NULL, DATEADD(DAY,-33,@now), DATEADD(HOUR,-120,@iniStart), NULL, NULL),
 (@ini, @faris,  1, @iniRev, NULL,   N'Offered',   N'Online',   DATEADD(DAY,-34,@now), DATEADD(DAY,-34,@now), DATEADD(DAY,-34,@now), DATEADD(HOUR,-2,@now), DATEADD(HOUR,22,@now), NULL, NULL, NULL, NULL),
 (@ini, @huda,   1, @iniRev, NULL,   N'Withdrawn', N'Online',   DATEADD(DAY,-34,@now), DATEADD(DAY,-34,@now), NULL, NULL, NULL, NULL, NULL, DATEADD(DAY,-25,@now), N'Withdrawn'),
 (@ini, @huda,   2, @iniRev, @rHuda, N'Queued',    N'Online',   DATEADD(DAY,-4,@now),  DATEADD(DAY,-4,@now),  DATEADD(DAY,-4,@now), NULL, NULL, NULL, NULL, NULL, NULL),
 (@ini, @sami,   1, @iniRev, NULL,   N'Pending',   N'Online',   DATEADD(DAY,-3,@now),  DATEADD(DAY,-3,@now),  NULL, NULL, NULL, NULL, NULL, NULL, NULL),
 (@ini, @tariq,  1, @iniRev, NULL,   N'Rejected',  N'Online',   DATEADD(DAY,-33,@now), DATEADD(DAY,-33,@now), NULL, NULL, NULL, NULL, NULL, DATEADD(DAY,-32,@now), N'Rejected');
DECLARE @appOmar bigint = (SELECT Id FROM institution.InitiativeApplication WHERE InitiativeId = @ini AND PersonId = @omar);
DECLARE @appNoor bigint = (SELECT Id FROM institution.InitiativeApplication WHERE InitiativeId = @ini AND PersonId = @noor);
DECLARE @appKareem bigint = (SELECT Id FROM institution.InitiativeApplication WHERE InitiativeId = @ini AND PersonId = @kareem);
DECLARE @appFaris bigint = (SELECT Id FROM institution.InitiativeApplication WHERE InitiativeId = @ini AND PersonId = @faris);
DECLARE @appHuda1 bigint = (SELECT Id FROM institution.InitiativeApplication WHERE InitiativeId = @ini AND PersonId = @huda AND AttemptNo = 1);
DECLARE @appHuda2 bigint = (SELECT Id FROM institution.InitiativeApplication WHERE InitiativeId = @ini AND PersonId = @huda AND AttemptNo = 2);
DECLARE @appTariq bigint = (SELECT Id FROM institution.InitiativeApplication WHERE InitiativeId = @ini AND PersonId = @tariq);

-- completion record for an accepted participant
INSERT session.Completion (Kind, PersonId, ApplicationId, Status, BasisJson) VALUES (N'Initiative', @omar, @appOmar, N'Pending', N'{"attendedSessions":1,"requiredSessions":8}');

------------------------------------------------------------------------------------------------------
-- 3.7 Coach: operational group, invited / expired / pending / active members, program
------------------------------------------------------------------------------------------------------
INSERT coach.OperationalGroup (InitiativeId, Name, Status, CoachPersonId, CoachStaffAppointmentId, CoachAssignedAtUtc, Purpose, Description, Capacity, RequiresApproval)
VALUES (@ini, N'Alpha Group', N'Open', @rania, @apptCoach, DATEADD(DAY,-30,@now), N'Weekly accountability for the Focus Camp.', N'First group of the Focus Camp (demo).', 25, 0);
DECLARE @grpAlpha bigint = SCOPE_IDENTITY();

INSERT coach.CoachProgram (OwnerPersonId, Status, Title, PublishedJson, PublishedVersionNo, PublishedAtUtc)
VALUES (@rania, N'Published', N'Deep Work Mentoring (Demo)', N'{"weeks":6,"outline":["Plan","Protect","Practice","Review"]}', 1, DATEADD(DAY,-60,@now));
DECLARE @prog bigint = SCOPE_IDENTITY();
INSERT coach.OperationalGroup (ProgramId, Name, Status, CoachPersonId, CoachAssignedAtUtc, Purpose, Capacity, RequiresApproval)
VALUES (@prog, N'Program Group 1', N'Open', @rania, DATEADD(DAY,-60,@now), N'Peer group for the Deep Work program.', 12, 1);
DECLARE @grpProg bigint = SCOPE_IDENTITY();

INSERT coach.GroupMembership (GroupId, ApplicationId, PersonId, Status, StartedAtUtc) VALUES
 (@grpAlpha, @appOmar, @omar, N'Active', DATEADD(DAY,-30,@now)),
 (@grpAlpha, @appNoor, @noor, N'Active', DATEADD(DAY,-30,@now));
INSERT coach.GroupMembership (GroupId, PersonId, Status) VALUES (@grpProg, @layla, N'Pending');   -- waits for coach approval (group RequiresApproval)
INSERT coach.GroupMembership (GroupId, NormalizedEmail, TokenHash, InviteExpiresAtUtc, InvitedByPersonId, Status) VALUES
 (@grpProg, N'sara.invitee@example.com', HASHBYTES('SHA2_512', N'demo-only-group-token-1'), DATEADD(DAY,5,@now), @rania, N'Invited');
-- an invitation to a person who never registered, now expired: PersonId stays NULL (audit finding A1, fixed)
INSERT coach.GroupMembership (GroupId, NormalizedEmail, TokenHash, InviteExpiresAtUtc, InvitedByPersonId, Status, EndedAtUtc, EndReason) VALUES
 (@grpProg, N'old.invitee@example.com', HASHBYTES('SHA2_512', N'demo-only-group-token-2'), DATEADD(DAY,-20,@now), @rania, N'Expired', DATEADD(DAY,-20,@now), N'Expired');

------------------------------------------------------------------------------------------------------
-- 3.8 Tasks, submissions, review decisions, report
------------------------------------------------------------------------------------------------------
INSERT task.Assignment (GroupId, AuthorPersonId, Title, Instructions, ReviewMode, IsRequired, Status, PracticeVersionId, StartsAtUtc, DueAtUtc, HistoryJson)
VALUES (@grpAlpha, @rania, N'Week 1: one depth block', N'Complete one Depth Focus Block and add a short reflection.', N'CoachReview', 1, N'Published', @pvDepth1, DATEADD(DAY,-12,@now), DATEADD(DAY,-5,@now),
        N'[{"revisionNo":1,"title":"Week 1: one depth block","dueAtUtc":"2000-01-01T00:00:00Z","reason":"Created","changedAtUtc":"2000-01-01T00:00:00Z"}]');
DECLARE @asg bigint = SCOPE_IDENTITY();
INSERT task.AssignmentRecipient (AssignmentId, PersonId, AssignedAtUtc, Status, LastAttemptNo) VALUES
 (@asg, @omar, DATEADD(DAY,-12,@now), N'Approved', 1),
 (@asg, @noor, DATEADD(DAY,-12,@now), N'Submitted', 2);
DECLARE @recOmar bigint = (SELECT Id FROM task.AssignmentRecipient WHERE AssignmentId = @asg AND PersonId = @omar);
DECLARE @recNoor bigint = (SELECT Id FROM task.AssignmentRecipient WHERE AssignmentId = @asg AND PersonId = @noor);

INSERT activity.PracticeAttempt (PersonId, PracticeVersionId, Source, Status, Valid, OutcomeCode, ScoreValue, StartedAtUtc, EndedAtUtc, Title, ResultingTier, ProgressionOutcome)
VALUES (@omar, @pvDepth1, N'Assignment', N'Completed', 1, N'valid', 91.0, DATEADD(DAY,-8,@now), DATEADD(DAY,-8,DATEADD(MINUTE,11,@now)), N'Depth Focus Block', 1, N'Stayed');
DECLARE @attOmar bigint = SCOPE_IDENTITY();

INSERT task.SubmissionAttempt (RecipientId, AttemptNo, Body, PracticeAttemptId, SubmittedAtUtc) VALUES
 (@recOmar, 1, N'Finished the block; phone in another room.', @attOmar, DATEADD(DAY,-8,@now)),
 (@recNoor, 1, N'Did it but I was distracted.',                NULL,     DATEADD(DAY,-9,@now)),
 (@recNoor, 2, N'Second try with notifications off.',          NULL,     DATEADD(DAY,-3,@now));
DECLARE @subOmar bigint = (SELECT Id FROM task.SubmissionAttempt WHERE RecipientId = @recOmar AND AttemptNo = 1);
DECLARE @subNoor1 bigint = (SELECT Id FROM task.SubmissionAttempt WHERE RecipientId = @recNoor AND AttemptNo = 1);
INSERT task.ReviewDecision (AttemptId, ReviewerPersonId, Decision, Feedback, PrivateNote, DecidedAtUtc) VALUES
 (@subOmar,  @rania, N'Approved',      N'Great work, keep the same routine.',           N'Coach-only: strong candidate for peer mentor.', DATEADD(DAY,-7,@now)),
 (@subNoor1, @rania, N'NeedsRevision', N'Please retry with notifications turned off.',  NULL,                                              DATEADD(DAY,-8,@now));

INSERT task.OperationalReport (Kind, GroupId, AuthorPersonId, PeriodStartDate, PeriodEndDate, Status, MetricsSnapshotJson, BodyJson, SubmittedAtUtc)
VALUES (N'Coach', @grpAlpha, @rania, CAST(DATEADD(DAY,-14,@now) AS date), CAST(DATEADD(DAY,-7,@now) AS date), N'Submitted',
        N'{"members":2,"tasksAssigned":1,"approved":1}', N'{"observations":"Group engaged","issues":"none"}', DATEADD(DAY,-6,@now));

------------------------------------------------------------------------------------------------------
-- 3.9 Sessions, duties, registrations, attendance, excuse
------------------------------------------------------------------------------------------------------
INSERT session.Session (InitiativeId, Title, Mode, TimeZoneId, StartsAtUtc, EndsAtUtc, AttendanceRequired, CheckInBeforeMinutes, CheckInAfterMinutes, OnlineCapacity, InPersonCapacity, Status, Venue, ProtectedLinkRef, CompletionRuleRef) VALUES
 (@ini, N'Week 1 Focus Workshop', N'Hybrid', N'Africa/Cairo', DATEADD(DAY,-10,@now), DATEADD(HOUR,2,DATEADD(DAY,-10,@now)), 1, 30, 15, 10, 4, N'Completed', N'Lecture hall A (demo)', N'links/demo-week1', N'completion/attendance-80'),
 (@ini, N'Week 2 Focus Workshop', N'Online', N'Africa/Cairo', DATEADD(DAY,5,@now),  DATEADD(HOUR,2,DATEADD(DAY,5,@now)),  1, 30, 15, 10, NULL, N'Published', NULL, N'links/demo-week2', N'completion/attendance-80');
DECLARE @s1 bigint = (SELECT Id FROM session.Session WHERE InitiativeId = @ini AND Title = N'Week 1 Focus Workshop');
DECLARE @s2 bigint = (SELECT Id FROM session.Session WHERE InitiativeId = @ini AND Title = N'Week 2 Focus Workshop');
INSERT session.SessionDuty (SessionId, StaffAppointmentId, AssignedByPersonId, AssignedAtUtc) VALUES (@s1, @apptSup, @salim, DATEADD(DAY,-20,@now)), (@s2, @apptSup, @salim, DATEADD(DAY,-2,@now));
INSERT session.SessionRegistration (SessionId, PersonId, Mode, Status, RegisteredAtUtc, CredentialHash) VALUES
 (@s1, @omar, N'InPerson', N'Confirmed', DATEADD(DAY,-15,@now), HASHBYTES('SHA2_256', N'demo-only-checkin-omar')),
 (@s1, @noor, N'Online',   N'Confirmed', DATEADD(DAY,-15,@now), NULL),
 (@s2, @omar, N'Online',   N'Confirmed', DATEADD(DAY,-2,@now),  NULL),
 (@s2, @noor, N'Online',   N'Confirmed', DATEADD(DAY,-2,@now),  NULL);
DECLARE @regOmar1 bigint = (SELECT Id FROM session.SessionRegistration WHERE SessionId = @s1 AND PersonId = @omar);
DECLARE @regNoor1 bigint = (SELECT Id FROM session.SessionRegistration WHERE SessionId = @s1 AND PersonId = @noor);
INSERT session.Attendance (SessionId, PersonId, RegistrationId, Status, Method, RecordedByPersonId, RecordedAtUtc) VALUES
 (@s1, @omar, @regOmar1, N'Present', N'QrCode', @mona, DATEADD(DAY,-10,@now)),
 (@s1, @noor, @regNoor1, N'Absent',  NULL,      @mona, DATEADD(DAY,-10,DATEADD(HOUR,3,@now)));
DECLARE @attNoor bigint = (SELECT Id FROM session.Attendance WHERE SessionId = @s1 AND PersonId = @noor);
INSERT session.AbsenceExcuse (AttendanceId, PersonId, Reason, FileId, Status) VALUES (@attNoor, @noor, N'Medical appointment that day (demo).', @fileExcuse, N'Submitted');

------------------------------------------------------------------------------------------------------
-- 3.10 Institution outdoor activity (camp): forms, terms, staff, cohort, bookings, session, incident
------------------------------------------------------------------------------------------------------
INSERT provider.Experience (OrganizationId, Kind, Status) VALUES (@prov, N'Camp', N'Draft');
DECLARE @exp bigint = SCOPE_IDENTITY();
INSERT forms.Form (Purpose, Title, ExperienceId, Status) VALUES (N'Feedback', N'Camp feedback survey', @exp, N'Draft');
DECLARE @frmFb bigint = SCOPE_IDENTITY();
INSERT forms.FormVersion (FormId, VersionNo, ConsentNoticeVersion, OpensAtUtc, ClosesAtUtc, PublishedByPersonId, PublishedAtUtc, DefinitionJson)
VALUES (@frmFb, 1, N'notice-2027-01', DATEADD(DAY,-3,@now), DATEADD(DAY,30,@now), @yusuf, DATEADD(DAY,-3,@now),
 N'{"questions":[{"key":"q1","type":"single","prompt":"How was day 1?","required":true,"options":[{"code":"good","label":"Good"},{"code":"ok","label":"OK"}]},{"key":"q2","type":"text","prompt":"Comments","required":false}]}');
DECLARE @frmFbV bigint = SCOPE_IDENTITY();
UPDATE forms.Form SET Status = N'Published', CurrentVersionId = @frmFbV WHERE Id = @frmFb;

INSERT provider.ExperienceRevision (ExperienceId, RevisionNo, Title, City, Venue, TimeZoneId, StartsAtUtc, EndsAtUtc, Capacity, WaitlistEnabled, BookingOpensAtUtc, BookingClosesAtUtc, OfferHoldHours, AudienceCode, MinAge, MaxAge, ConsentNoticeVersion, SafetyRef, CancellationPolicyRef, CostKind, Price, Currency, CompletionRuleRef, RequiresApproval, ParticipantFormVersionId, PublishedSnapshotJson, PublishedByPersonId, PublishedAtUtc)
VALUES (@exp, 1, N'Weekend Wilderness Reset (Demo)', N'Dahab', N'Demo campsite', N'Africa/Cairo', DATEADD(DAY,-2,@now), DATEADD(DAY,5,@now), 20, 1, DATEADD(DAY,-40,@now), DATEADD(DAY,-3,@now), 24, N'adults', 18, 40, N'notice-2027-01', N'safety/demo-camp-v1', N'cancel/demo-camp-v1', N'Paid', 120.0000, N'USD', N'completion/camp-attendance', 0, @frmFbV, N'{"title":"Weekend Wilderness Reset (Demo)","capacity":20}', @yusuf, DATEADD(DAY,-40,@now));
DECLARE @expRev bigint = SCOPE_IDENTITY();
UPDATE provider.Experience SET Status = N'Published', CurrentRevisionId = @expRev WHERE Id = @exp;

INSERT org.StaffAppointment (ExperienceId, Role, Status, NormalizedEmail, TokenHash, ExpiresAtUtc, InvitedByPersonId, InvitedAtUtc, PersonId, AcceptedAtUtc, CanManageCohorts)
VALUES (@exp, N'Supervisor', N'Active', N'dana.provider@example.com', HASHBYTES('SHA2_512', N'demo-only-staff-token-3'), DATEADD(DAY,-35,@now), @yusuf, DATEADD(DAY,-39,@now), @dana, DATEADD(DAY,-38,@now), 1);
DECLARE @apptDana bigint = (SELECT Id FROM org.StaffAppointment WHERE ExperienceId = @exp AND Role = N'Supervisor');
INSERT provider.ProviderCohort (ExperienceId, SupervisorAppointmentId, Name, Description, Capacity, JoinTokenHash)
VALUES (@exp, @apptDana, N'Cohort A', N'Morning group (demo)', 10, HASHBYTES('SHA2_512', N'demo-only-cohort-token-1'));
DECLARE @cohort bigint = SCOPE_IDENTITY();

INSERT provider.ExperienceBooking (ExperienceId, PersonId, RevisionId, Status, Mode, ConsentAtUtc, BookedAtUtc, ConfirmedAtUtc, CohortId, CredentialHash) VALUES
 (@exp, @layla, @expRev, N'Confirmed', N'InPerson', DATEADD(DAY,-20,@now), DATEADD(DAY,-20,@now), DATEADD(DAY,-20,@now), @cohort, HASHBYTES('SHA2_256', N'demo-only-checkin-layla')),
 (@exp, @tariq, @expRev, N'Confirmed', N'InPerson', DATEADD(DAY,-19,@now), DATEADD(DAY,-19,@now), DATEADD(DAY,-19,@now), @cohort, HASHBYTES('SHA2_256', N'demo-only-checkin-tariq'));
INSERT provider.ExperienceBooking (ExperienceId, PersonId, RevisionId, Status, Mode, ConsentAtUtc, BookedAtUtc, CancelledAtUtc, CancelReason)
VALUES (@exp, @huda, @expRev, N'Cancelled', N'InPerson', DATEADD(DAY,-18,@now), DATEADD(DAY,-18,@now), DATEADD(DAY,-15,@now), N'Schedule conflict (demo).');
DECLARE @bkLayla bigint = (SELECT Id FROM provider.ExperienceBooking WHERE ExperienceId = @exp AND PersonId = @layla);
DECLARE @bkTariq bigint = (SELECT Id FROM provider.ExperienceBooking WHERE ExperienceId = @exp AND PersonId = @tariq);

INSERT session.Session (ExperienceId, Title, Mode, TimeZoneId, StartsAtUtc, EndsAtUtc, AttendanceRequired, CheckInBeforeMinutes, CheckInAfterMinutes, InPersonCapacity, Status, Venue, CompletionRuleRef)
VALUES (@exp, N'Camp day 1', N'InPerson', N'Africa/Cairo', DATEADD(DAY,-2,@now), DATEADD(HOUR,8,DATEADD(DAY,-2,@now)), 1, 60, 30, 20, N'Completed', N'Demo campsite', N'completion/camp-attendance');
DECLARE @sCamp bigint = SCOPE_IDENTITY();
INSERT session.SessionDuty (SessionId, StaffAppointmentId, AssignedByPersonId, AssignedAtUtc) VALUES (@sCamp, @apptDana, @yusuf, DATEADD(DAY,-10,@now));
INSERT session.Attendance (SessionId, PersonId, BookingId, Status, Method, RecordedByPersonId, RecordedAtUtc) VALUES
 (@sCamp, @layla, @bkLayla, N'Present', N'QrCode', @dana, DATEADD(DAY,-2,@now)),
 (@sCamp, @tariq, @bkTariq, N'Late',    N'Typed',  @dana, DATEADD(DAY,-2,DATEADD(MINUTE,20,@now)));
INSERT session.Completion (Kind, PersonId, BookingId, Status, EvaluatorPersonId, EvaluatedAtUtc, BasisJson) VALUES (N'Camp', @layla, @bkLayla, N'Pending', NULL, NULL, N'{"attendedDays":1,"requiredDays":3}');
INSERT provider.ProviderIncident (ExperienceId, SessionId, ReportedByPersonId, Summary, OccurredAtUtc, Status)
VALUES (@exp, @sCamp, @dana, N'Minor blister on the trail; first aid given; no further action (demo).', DATEADD(DAY,-2,@now), N'Open');

-- survey response and a competition entry with a judge's scores
INSERT forms.FormResponse (FormVersionId, PersonId, ResponseNo, Status, ConsentAtUtc, SubmittedAtUtc, AnswersJson)
VALUES (@frmFbV, @layla, 1, N'Submitted', DATEADD(DAY,-1,@now), DATEADD(DAY,-1,@now), N'{"q1":{"choice":["good"]},"q2":{"text":"Beautiful place, clear instructions."}}');
INSERT forms.Form (Purpose, Title, InitiativeId, Status) VALUES (N'Competition', N'Focus Challenge entries', @ini, N'Draft');
DECLARE @frmComp bigint = SCOPE_IDENTITY();
INSERT forms.FormVersion (FormId, VersionNo, ConsentNoticeVersion, OpensAtUtc, ClosesAtUtc, PublishedByPersonId, PublishedAtUtc, DefinitionJson, EntryPolicyJson)
VALUES (@frmComp, 1, N'notice-2027-01', DATEADD(DAY,-10,@now), DATEADD(DAY,10,@now), @salim, DATEADD(DAY,-10,@now),
 N'{"questions":[{"key":"q1","type":"text","prompt":"Describe your best focus routine","required":true}],"criteria":[{"code":"c1","label":"Clarity","max":10,"weight":1},{"code":"c2","label":"Originality","max":10,"weight":1}]}', N'{"maxEntriesPerPerson":1}');
DECLARE @frmCompV bigint = SCOPE_IDENTITY();
UPDATE forms.Form SET Status = N'Published', CurrentVersionId = @frmCompV WHERE Id = @frmComp;
INSERT forms.FormResponse (FormVersionId, PersonId, ResponseNo, Status, ConsentAtUtc, SubmittedAtUtc, AnswersJson)
VALUES (@frmCompV, @omar, 1, N'Submitted', DATEADD(DAY,-5,@now), DATEADD(DAY,-5,@now), N'{"q1":{"text":"Phone in a drawer, one 25 minute block, then a walk."}}');
DECLARE @rComp bigint = (SELECT Id FROM forms.FormResponse WHERE FormVersionId = @frmCompV AND PersonId = @omar);
INSERT forms.CompetitionJudgment (ResponseId, JudgePersonId, Decision, DecidedAtUtc, ScoresJson, Feedback)
VALUES (@rComp, @rania, N'Scored', DATEADD(DAY,-4,@now), N'[{"criterion":"c1","score":8.5},{"criterion":"c2","score":7.0}]', N'Clear and practical.');

------------------------------------------------------------------------------------------------------
-- 3.11 Partnership, community and moderation
------------------------------------------------------------------------------------------------------
INSERT partnership.PartnershipLink (InitiativeId, ProgramId, RequestedByPersonId, Purpose, DataSharingScopeJson, StartsOnLocalDate, Status, RespondedByPersonId, RespondedAtUtc)
VALUES (@ini, @prog, @salim, N'Coach program supports the Focus Camp groups (demo).', N'{"share":["attendanceSummary"],"exclude":["privateNotes"]}', CAST(DATEADD(DAY,-30,@now) AS date), N'Accepted', @rania, DATEADD(DAY,-29,@now));

INSERT community.Post (AuthorPersonId, Body, TopicCode, Status, PublishedAtUtc, SharedAchievementJson)
VALUES (@layla, N'أسبوعي الأول بدون تمرير لا نهائي — ما أفضل نصائحكم؟ (First week without endless scrolling. Tips welcome!)', N'habits', N'Published', DATEADD(DAY,-6,@now), N'{"kind":"routine","title":"Evening walk","date":"2027-01-10"}');
DECLARE @post bigint = SCOPE_IDENTITY();
INSERT community.Comment (PostId, AuthorPersonId, Body) VALUES (@post, @omar, N'Keeping the phone in another room helped me a lot.');
DECLARE @comment bigint = SCOPE_IDENTITY();
INSERT community.PostInteraction (PostId, PersonId, Kind, ReactionCode) VALUES (@post, @omar, N'Reaction', N'support'), (@post, @noor, N'Bookmark', NULL);
INSERT community.ContentReport (ReporterPersonId, CommentId, ReasonCode, Details, Status)
VALUES (@noor, @comment, N'off-topic', N'Demo report: not relevant to the post.', N'Submitted');

------------------------------------------------------------------------------------------------------
-- 3.12 Audit history, notifications and outbox (written in the same transaction as the state change)
------------------------------------------------------------------------------------------------------
INSERT ops.AuditEvent (ResourceKind, ResourceId, Action, ActorPersonId, ActorCapacity, BeforeStatus, AfterStatus, Reason, AtUtc, DetailJson) VALUES
 (N'InitiativeApplication', @appOmar,   N'Accept',   @salim, N'Representative', N'Pending',  N'Accepted',  NULL,                                  DATEADD(DAY,-33,@now), N'{"seatsUsedAfter":1}'),
 (N'InitiativeApplication', @appNoor,   N'Accept',   @salim, N'Representative', N'Pending',  N'Accepted',  NULL,                                  DATEADD(DAY,-33,@now), N'{"seatsUsedAfter":2}'),
 (N'InitiativeApplication', @appKareem, N'Suspend',  @salim, N'Representative', N'Accepted', N'Suspended', N'Attendance policy review (demo).',   DATEADD(DAY,-12,@now), NULL),
 (N'InitiativeApplication', @appFaris,  N'Offer',    @salim, N'Representative', N'Queued',   N'Offered',   NULL,                                  DATEADD(HOUR,-2,@now), N'{"holdHours":24}'),
 (N'InitiativeApplication', @appHuda1,  N'Withdraw', @huda,  N'Participant',    N'Pending',  N'Withdrawn', N'Schedule conflict (demo).',          DATEADD(DAY,-25,@now), N'{"beforeCutoff":true}'),
 (N'InitiativeApplication', @appHuda2,  N'Reapply',  @huda,  N'Participant',    NULL,        N'Queued',    NULL,                                  DATEADD(DAY,-4,@now),  N'{"attemptNo":2}'),
 (N'InitiativeApplication', @appTariq,  N'Reject',   @salim, N'Representative', N'Pending',  N'Rejected',  N'Does not meet audience rule (demo).',DATEADD(DAY,-32,@now), NULL),
 (N'Attendance',            @attNoor,   N'Record',   @mona,  N'Supervisor',     NULL,        N'Absent',    NULL,                                  DATEADD(DAY,-10,@now), NULL),
 (N'ContentRelease',        1,          N'Publish',  @admin, N'Admin',          N'Draft',    N'Published', N'Garden rules v1',                    DATEADD(DAY,-100,@now),NULL);

DECLARE @evAccept uniqueidentifier = NEWID();
DECLARE @evResched uniqueidentifier = NEWID();
INSERT ops.OutboxMessage (EventPublicId, DedupKey, EventType, Channel, PayloadJson, OccurredAtUtc, Status, DeliveredAtUtc) VALUES
 (@evAccept,  CONCAT(@omar, N':initiative.application.accepted'), N'initiative.application.accepted', N'Email', N'{"to":"omar.student@example.com","template":"initiative.application.accepted"}', DATEADD(DAY,-33,@now), N'Delivered', DATEADD(DAY,-33,@now)),
 -- one event, two recipients: same EventPublicId, different DedupKey (audit finding A5)
 (@evResched, CONCAT(@omar, N':session.rescheduled'), N'session.rescheduled', N'Email', N'{"to":"omar.student@example.com","template":"session.rescheduled"}', DATEADD(DAY,-2,@now), N'Pending', NULL),
 (@evResched, CONCAT(@noor, N':session.rescheduled'), N'session.rescheduled', N'Email', N'{"to":"noor.student@example.com","template":"session.rescheduled"}', DATEADD(DAY,-2,@now), N'Pending', NULL);
DECLARE @obAccept bigint = (SELECT Id FROM ops.OutboxMessage WHERE EventPublicId = @evAccept);
INSERT ops.Notification (RecipientPersonId, EventPublicId, TemplateCode, ResourceKind, ResourceId, Status, EmailOutboxMessageId, ParamsJson) VALUES
 (@omar, @evAccept,  N'initiative.application.accepted', N'InitiativeApplication', @appOmar, N'Read',  @obAccept, N'{"initiativeTitle":"Focus Camp (Demo)"}'),
 (@omar, @evResched, N'session.rescheduled',             N'Session',               @s2,       N'Ready', NULL,      N'{"sessionTitle":"Week 2 Focus Workshop"}'),
 (@noor, @evResched, N'session.rescheduled',             N'Session',               @s2,       N'Ready', NULL,      N'{"sessionTitle":"Week 2 Focus Workshop"}');
UPDATE ops.Notification SET ReadAtUtc = DATEADD(DAY,-33,@now) WHERE RecipientPersonId = @omar AND TemplateCode = N'initiative.application.accepted';

COMMIT TRANSACTION;
PRINT N'DEMO ONLY seed data inserted.';
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    PRINT N'Seed failed and was rolled back: ' + ERROR_MESSAGE() + N' (line ' + CAST(ERROR_LINE() AS nvarchar(12)) + N')';
    THROW;
END CATCH;
GO


-- End of install parts. Re-enable execution (it was only switched off if the schema already existed).
SET NOEXEC OFF;
GO
PRINT N'DeepSprout_V5_Demo ready.';
SELECT (SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped = 0)            AS [Tables],
       (SELECT COUNT(*) FROM sys.schemas s WHERE EXISTS (SELECT 1 FROM sys.tables t WHERE t.schema_id = s.schema_id)) AS [Schemas],
       (SELECT COUNT(*) FROM sys.foreign_keys)                              AS [ForeignKeys],
       (SELECT COUNT(*) FROM sys.indexes WHERE is_unique = 1 AND has_filter = 1) AS [FilteredUniqueIndexes],
       (SELECT COUNT(*) FROM sys.check_constraints)                         AS [CheckConstraints],
       (SELECT COUNT(*) FROM sys.triggers)                                  AS [Triggers];
GO


-- PART 4 ---------------------------------------------------------------------------------------------
/*=====================================================================================================
  DEMONSTRATION QUERIES
  Read-only SELECTs for the presentation. Run each block on its own (highlight, F5).
  Roles are not stored in a "roles" table: a person's capacity comes from the row that links them to something.
=====================================================================================================*/

-- Q1. All people and the roles they hold ------------------------------------------------------------
SELECT p.Id, p.DisplayName, p.NormalizedEmail,
       CONCAT_WS(N', ',
         p.PlatformRole,
         CASE WHEN p.IndividualEnabledAtUtc IS NOT NULL THEN N'Individual' END,
         (SELECT STRING_AGG(r, N', ') FROM (
              SELECT DISTINCT N'Representative of ' + o.Name AS r FROM org.OrganizationMember m JOIN org.Organization o ON o.Id = m.OrganizationId WHERE m.PersonId = p.Id AND m.Status = N'Active'
              UNION SELECT DISTINCT N'Coach (verified)' FROM org.VerificationCase v WHERE v.ApplicantPersonId = p.Id AND v.Kind = N'Coach' AND v.Status = N'Approved'
              UNION SELECT DISTINCT sa.Role + N' (' + CASE WHEN sa.InitiativeId IS NOT NULL THEN N'initiative' ELSE N'experience' END + N')' FROM org.StaffAppointment sa WHERE sa.PersonId = p.Id AND sa.Status = N'Active'
              UNION SELECT DISTINCT N'Participant (' + a.Status + N')' FROM institution.InitiativeApplication a WHERE a.PersonId = p.Id AND a.Status IN (N'Accepted', N'Suspended', N'Offered', N'Queued', N'Pending')
          ) x)) AS Roles
FROM iam.Person p
ORDER BY p.Id;

-- Q2. Organizations and their representatives, with verification state ------------------------------------
SELECT o.Name, o.Kind, o.Status AS OrgStatus, p.DisplayName AS Representative, m.Status AS MembershipStatus,
       v.Status AS VerificationStatus, adm.DisplayName AS VerifiedBy
FROM org.Organization o
LEFT JOIN org.OrganizationMember m ON m.OrganizationId = o.Id
LEFT JOIN iam.Person p ON p.Id = m.PersonId
LEFT JOIN org.VerificationCase v ON v.OrganizationId = o.Id
LEFT JOIN iam.Person adm ON adm.Id = v.DecidedByPersonId;

-- Q3. Initiatives and their CURRENT published terms (root -> current revision) -------------------------------
SELECT i.Id AS InitiativeId, org.Name AS Institution, i.Status, r.RevisionNo, r.Title, r.OperatingMode, r.ParticipationMode,
       r.Capacity, r.WaitlistEnabled, r.StartsAtUtc, r.EndsAtUtc, r.CostKind
FROM institution.Initiative i
JOIN institution.InitiativeRevision r ON r.Id = i.CurrentRevisionId
JOIN org.Organization org ON org.Id = i.InstitutionId;

-- Q4. Applications by status: participants, waitlist, pending, history (attempts) ----------------------------
SELECT r.Title AS Initiative, p.DisplayName, a.AttemptNo, a.Status, a.ParticipationMode,
       a.AcceptedAtUtc, a.WithdrawalCutoffAtUtc, a.EndReason
FROM institution.InitiativeApplication a
JOIN institution.Initiative i ON i.Id = a.InitiativeId
JOIN institution.InitiativeRevision r ON r.Id = i.CurrentRevisionId
JOIN iam.Person p ON p.Id = a.PersonId
ORDER BY CASE a.Status WHEN N'Accepted' THEN 1 WHEN N'Suspended' THEN 2 WHEN N'Offered' THEN 3 WHEN N'Queued' THEN 4 WHEN N'Pending' THEN 5 ELSE 6 END, p.DisplayName, a.AttemptNo;

-- Q5. Remaining seats (seats in use = Offered + Accepted + Suspended; Pending/Queued hold no seat) -----------
SELECT r.Title, r.Capacity,
       SUM(CASE WHEN a.Status IN (N'Offered', N'Accepted', N'Suspended') THEN 1 ELSE 0 END) AS SeatsInUse,
       r.Capacity - SUM(CASE WHEN a.Status IN (N'Offered', N'Accepted', N'Suspended') THEN 1 ELSE 0 END) AS SeatsRemaining,
       SUM(CASE WHEN a.Status = N'Queued' THEN 1 ELSE 0 END) AS OnWaitlist
FROM institution.Initiative i
JOIN institution.InitiativeRevision r ON r.Id = i.CurrentRevisionId
LEFT JOIN institution.InitiativeApplication a ON a.InitiativeId = i.Id
GROUP BY r.Title, r.Capacity;

-- Q6. Operational groups with coach and members (including pending approval and open invitations) ------------
SELECT g.Name AS GroupName, CASE WHEN g.InitiativeId IS NOT NULL THEN N'Initiative group' ELSE N'Program group' END AS GroupKind,
       coach.DisplayName AS Coach, g.Capacity, g.RequiresApproval,
       COALESCE(mp.DisplayName, gm.NormalizedEmail + N' (not registered)') AS MemberOrInvitee, gm.Status AS MembershipStatus
FROM coach.OperationalGroup g
LEFT JOIN iam.Person coach ON coach.Id = g.CoachPersonId
LEFT JOIN coach.GroupMembership gm ON gm.GroupId = g.Id
LEFT JOIN iam.Person mp ON mp.Id = gm.PersonId
ORDER BY g.Id, gm.Status, MemberOrInvitee;

-- Q7. Sessions with attendance (registration -> attendance, supervisors on duty) ---------------------------
SELECT s.Title, s.Mode, s.Status AS SessionStatus, s.StartsAtUtc,
       p.DisplayName AS Person, at.Status AS Attendance, rec.DisplayName AS RecordedBy,
       CASE WHEN ex.Id IS NOT NULL THEN CONCAT(N'Excuse: ', ex.Status) END AS Excuse
FROM session.Session s
LEFT JOIN session.Attendance at ON at.SessionId = s.Id
LEFT JOIN iam.Person p ON p.Id = at.PersonId
LEFT JOIN iam.Person rec ON rec.Id = at.RecordedByPersonId
LEFT JOIN session.AbsenceExcuse ex ON ex.AttendanceId = at.Id
ORDER BY s.StartsAtUtc, p.DisplayName;

-- Q8. Assignments, submissions and reviews (the coach's PrivateNote is never shown to students) -------------
SELECT a.Title AS Assignment, g.Name AS GroupName, st.DisplayName AS Student, rc.Status AS RecipientStatus,
       sa.AttemptNo, sa.SubmittedAtUtc, rd.Decision, rv.DisplayName AS Reviewer, rd.Feedback
FROM task.Assignment a
JOIN coach.OperationalGroup g ON g.Id = a.GroupId
JOIN task.AssignmentRecipient rc ON rc.AssignmentId = a.Id
JOIN iam.Person st ON st.Id = rc.PersonId
LEFT JOIN task.SubmissionAttempt sa ON sa.RecipientId = rc.Id
LEFT JOIN task.ReviewDecision rd ON rd.AttemptId = sa.Id
LEFT JOIN iam.Person rv ON rv.Id = rd.ReviewerPersonId
ORDER BY st.DisplayName, sa.AttemptNo;

-- Q9. Lab attempts and results -------------------------------------------------------------------------
SELECT p.DisplayName, at.InstrumentCode, at.Kind, at.Status, at.WindowKey, at.PrimaryScore, at.ScoringVersion, at.FinishedAtUtc
FROM lab.AssessmentAttempt at
JOIN iam.Person p ON p.Id = at.PersonId
ORDER BY at.Kind, at.InstrumentCode;

-- Q10. Practice, recovery plan and offline routine activity -------------------------------------------------
SELECT N'Practice' AS Activity, d.Title + N' v' + CAST(v.VersionNo AS nvarchar(10)) AS Item, pa.Status, CAST(pa.ScoreValue AS nvarchar(20)) AS Detail, pa.StartedAtUtc AS AtUtc, p.DisplayName
FROM activity.PracticeAttempt pa
JOIN activity.PracticeVersion v ON v.Id = pa.PracticeVersionId
JOIN activity.PracticeDefinition d ON d.Id = v.DefinitionId
JOIN iam.Person p ON p.Id = pa.PersonId
UNION ALL
SELECT N'Routine check-in', r.Title, c.State, NULL, c.RecordedAtUtc, p.DisplayName
FROM activity.RoutineCheckIn c JOIN activity.OfflineRoutine r ON r.Id = c.RoutineId JOIN iam.Person p ON p.Id = c.PersonId
UNION ALL
SELECT N'Plan action', sa.ActionKind, sa.Status, CONCAT(N'plan revision ', pr.RevisionNo), CAST(sa.LocalDate AS datetime2(3)), p.DisplayName
FROM recovery.ScheduledAction sa JOIN recovery.PlanRevision pr ON pr.Id = sa.PlanRevisionId JOIN iam.Person p ON p.Id = sa.PersonId
UNION ALL
SELECT N'Digital Shield', CONCAT(N'usage on ', bu.LocalDate), N'ObservedMinutes', CAST(bu.ObservedSeconds / 60 AS nvarchar(20)), bu.ReceivedAtUtc, p.DisplayName
FROM shield.BrowserUsagePeriod bu JOIN iam.Person p ON p.Id = bu.PersonId
ORDER BY AtUtc;

-- Q10b. Digital Shield usage per site family, read from DomainsJson ----------------------------------------
SELECT bu.LocalDate, d.[d] AS SiteFamily, d.[s] AS Seconds
FROM shield.BrowserUsagePeriod bu
CROSS APPLY OPENJSON(bu.DomainsJson) WITH ([d] nvarchar(40) '$.d', [s] int '$.s') d
ORDER BY bu.LocalDate, d.[s] DESC;

-- Q11. Provider experiences, remaining seats, cohorts and bookings -----------------------------------------
SELECT r.Title, e.Status, r.Capacity,
       SUM(CASE WHEN b.Status IN (N'Offered', N'Confirmed') THEN 1 ELSE 0 END) AS SeatsInUse,
       r.Capacity - SUM(CASE WHEN b.Status IN (N'Offered', N'Confirmed') THEN 1 ELSE 0 END) AS SeatsRemaining,
       p.DisplayName AS Booker, b.Status AS BookingStatus, c.Name AS Cohort, sup.DisplayName AS CohortSupervisor
FROM provider.Experience e
JOIN provider.ExperienceRevision r ON r.Id = e.CurrentRevisionId
LEFT JOIN provider.ExperienceBooking b ON b.ExperienceId = e.Id
LEFT JOIN iam.Person p ON p.Id = b.PersonId
LEFT JOIN provider.ProviderCohort c ON c.Id = b.CohortId
LEFT JOIN org.StaffAppointment sa ON sa.Id = c.SupervisorAppointmentId
LEFT JOIN iam.Person sup ON sup.Id = sa.PersonId
GROUP BY r.Title, e.Status, r.Capacity, p.DisplayName, b.Status, c.Name, sup.DisplayName;

-- Q12. Notifications, outbox (one event, many recipients) and audit history ----------------------------------
SELECT n.Id AS NotificationId, p.DisplayName AS Recipient, n.TemplateCode, n.Status AS NotificationStatus, ob.Channel, ob.Status AS EmailStatus
FROM ops.Notification n
JOIN iam.Person p ON p.Id = n.RecipientPersonId
LEFT JOIN ops.OutboxMessage ob ON ob.EventPublicId = n.EventPublicId AND ob.DedupKey = CONCAT(n.RecipientPersonId, N':', n.TemplateCode)
ORDER BY n.Id;

SELECT ae.AtUtc, ae.ResourceKind, ae.ResourceId, ae.Action, ae.BeforeStatus, ae.AfterStatus, actor.DisplayName AS Actor, ae.ActorCapacity, ae.Reason
FROM ops.AuditEvent ae
LEFT JOIN iam.Person actor ON actor.Id = ae.ActorPersonId
ORDER BY ae.AtUtc;

-- Bonus Q13. Schema summary by module (tables, columns) for the presentation ------------------------------------
SELECT s.name AS [Schema], COUNT(DISTINCT t.object_id) AS Tables, COUNT(c.column_id) AS Columns
FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id JOIN sys.columns c ON c.object_id = t.object_id
WHERE t.is_ms_shipped = 0
GROUP BY s.name ORDER BY s.name;
GO
