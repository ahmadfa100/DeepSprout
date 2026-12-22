using DeepSprout.Domain.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal sealed partial class ShowcaseSeeder
{
    // Removes every account except the administrator, with all of their business records.
    // 1. Mark rows: every other person, all Institution data, and every row that must point at a marked row.
    // 2. Delete marked rows with constraints paused, clear optional links from kept rows to removed rows.
    // 3. Re-enable every constraint WITH CHECK: SQL Server re-validates all rows, so any orphan rolls back the purge.
    // The administrator keeps their login, Google link, consent, personal plan, practice, post and subscription.
    private const string PurgeSql = """
        SET XACT_ABORT ON;
        DECLARE @admin bigint = (SELECT Id FROM iam.Person WHERE NormalizedEmail = UPPER(@email) AND PlatformRole = N'Admin' AND Status = N'Active');
        IF @admin IS NULL THROW 51210, N'The administrator account was not found.', 1;

        CREATE TABLE #doom (obj int NOT NULL, id bigint NOT NULL, PRIMARY KEY (obj, id));
        DECLARE @tables TABLE (obj int PRIMARY KEY, name nvarchar(300), schemaName sysname);
        INSERT @tables
        SELECT t.object_id, QUOTENAME(s.name) + N'.' + QUOTENAME(t.name), s.name
        FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
        WHERE (s.name <> N'dbo' OR t.name = N'AspNetUsers') AND EXISTS (SELECT 1 FROM sys.columns c
            WHERE c.object_id = t.object_id AND c.name = N'Id' AND TYPE_NAME(c.system_type_id) = N'bigint');

        DECLARE @sql nvarchar(max) = N'';
        INSERT #doom SELECT OBJECT_ID(N'iam.Person'), Id FROM iam.Person WHERE Id <> @admin;
        SELECT @sql += N'INSERT #doom SELECT ' + CAST(obj AS nvarchar(20)) + N', Id FROM ' + name + N';'
        FROM @tables WHERE schemaName IN (N'org', N'institution', N'coach', N'task', N'session', N'provider', N'forms', N'partnership');
        EXEC sys.sp_executesql @sql;
        INSERT #doom SELECT OBJECT_ID(N'files.SecureFile'), Id FROM files.SecureFile WHERE OwnerPersonId IS NULL OR OwnerPersonId <> @admin;
        INSERT #doom SELECT OBJECT_ID(N'ops.OutboxMessage'), Id FROM ops.OutboxMessage;
        INSERT #doom SELECT OBJECT_ID(N'ops.AuditEvent'), a.Id FROM ops.AuditEvent a
        WHERE a.ActorPersonId IS NULL OR a.ActorPersonId <> @admin
           OR a.ResourceKind NOT IN (N'PracticeAttempt', N'IndividualProfile', N'RecoveryCycle', N'PlanRevision', N'WeeklyReview',
                N'ScheduledAction', N'OfflineRoutine', N'RoutineCheckIn', N'community.Post', N'billing.Subscription')
           OR a.ResourceKind = N'community.Post' AND NOT EXISTS (SELECT 1 FROM community.Post p WHERE p.Id = a.ResourceId AND p.AuthorPersonId = @admin);
        -- Catalog content is materialized from App_Data/practices.json on demand; keep only versions the administrator used.
        INSERT #doom SELECT OBJECT_ID(N'activity.PracticeVersion'), v.Id FROM activity.PracticeVersion v
        WHERE NOT EXISTS (SELECT 1 FROM activity.PracticeAttempt a WHERE a.PracticeVersionId = v.Id AND a.PersonId = @admin)
          AND NOT EXISTS (SELECT 1 FROM recovery.ScheduledAction s WHERE s.PracticeVersionId = v.Id AND s.PersonId = @admin);

        DECLARE @fk TABLE (child int, col sysname, parent int, nullable bit);
        INSERT @fk SELECT fkc.parent_object_id, c.name, fkc.referenced_object_id, c.is_nullable
        FROM sys.foreign_key_columns fkc
        JOIN sys.columns c ON c.object_id = fkc.parent_object_id AND c.column_id = fkc.parent_column_id
        JOIN sys.columns r ON r.object_id = fkc.referenced_object_id AND r.column_id = fkc.referenced_column_id AND r.name = N'Id'
        WHERE fkc.parent_object_id IN (SELECT obj FROM @tables) AND fkc.referenced_object_id IN (SELECT obj FROM @tables);

        DECLARE @count int = -1;
        WHILE @count <> (SELECT COUNT(*) FROM #doom)
        BEGIN
            SET @count = (SELECT COUNT(*) FROM #doom);
            SET @sql = N'';
            SELECT @sql += N'INSERT #doom SELECT DISTINCT ' + CAST(f.child AS nvarchar(20)) + N', c.Id FROM ' + t.name + N' c WHERE c.' +
                QUOTENAME(f.col) + N' IN (SELECT id FROM #doom WHERE obj = ' + CAST(f.parent AS nvarchar(20)) +
                N') AND NOT EXISTS (SELECT 1 FROM #doom d WHERE d.obj = ' + CAST(f.child AS nvarchar(20)) + N' AND d.id = c.Id);'
            FROM @fk f JOIN @tables t ON t.obj = f.child WHERE f.nullable = 0;
            EXEC sys.sp_executesql @sql;
        END

        DECLARE @users TABLE (id bigint PRIMARY KEY);
        INSERT @users SELECT id FROM #doom WHERE obj = OBJECT_ID(N'dbo.AspNetUsers');
        DELETE FROM dbo.AspNetUserLogins WHERE UserId IN (SELECT id FROM @users);
        DELETE FROM dbo.AspNetUserClaims WHERE UserId IN (SELECT id FROM @users);
        DELETE FROM dbo.AspNetUserTokens WHERE UserId IN (SELECT id FROM @users);
        DELETE FROM dbo.AspNetUserRoles WHERE UserId IN (SELECT id FROM @users);

        SET @sql = N'';
        SELECT @sql += N'ALTER TABLE ' + name + N' NOCHECK CONSTRAINT ALL;' FROM @tables;
        EXEC sys.sp_executesql @sql;
        SET @sql = N'';
        SELECT @sql += N'DELETE c FROM ' + name + N' c JOIN #doom d ON d.obj = ' + CAST(obj AS nvarchar(20)) + N' AND d.id = c.Id;' FROM @tables;
        EXEC sys.sp_executesql @sql;
        SET @sql = N'';
        SELECT @sql += N'UPDATE ' + t.name + N' SET ' + QUOTENAME(f.col) + N' = NULL WHERE ' + QUOTENAME(f.col) +
            N' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ' + p.name + N' x WHERE x.Id = ' + t.name + N'.' + QUOTENAME(f.col) + N');'
        FROM @fk f JOIN @tables t ON t.obj = f.child JOIN @tables p ON p.obj = f.parent WHERE f.nullable = 1;
        EXEC sys.sp_executesql @sql;
        SET @sql = N'';
        SELECT @sql += N'ALTER TABLE ' + name + N' WITH CHECK CHECK CONSTRAINT ALL;' FROM @tables;
        EXEC sys.sp_executesql @sql;
        SELECT COUNT(*) AS [Value] FROM #doom;
        """;

    internal async Task Purge()
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var removed = await db.Database.SqlQueryRaw<int>(PurgeSql,
            new Microsoft.Data.SqlClient.SqlParameter("@email", ShowcaseSeed.AdminEmail)).ToListAsync(ct);
        await transaction.CommitAsync(ct);
        log.LogInformation("Purge removed {Rows} rows; only the administrator's account and records remain.", removed.Single());
        await MoveOrphanFiles();
    }

    // Files of removed records move to obj/purged-files so nothing is silently destroyed.
    private async Task MoveOrphanFiles()
    {
        var keys = (await db.SecureFile.AsNoTracking().Select(row => row.ObjectKey).ToListAsync(ct)).ToHashSet();
        var target = Path.Combine(settings["ShowcaseSeed:PurgedFiles"] ?? Path.Combine(environment.ContentRootPath, "obj", "purged-files"),
            DateTime.UtcNow.ToString("yyyyMMdd_HHmmss"));
        var folders = new[]
        {
            settings["AssignmentFiles:Directory"] ?? Path.Combine(environment.ContentRootPath, "obj", "assignment-files"),
            settings["InstitutionEvidence:Directory"] ?? Path.Combine(environment.ContentRootPath, "obj", "institution-evidence"),
            settings["InstitutionCovers:Directory"] ?? Path.Combine(environment.ContentRootPath, "obj", "institution-covers")
        };
        var covers = (await db.Organization.AsNoTracking().Select(row => row.ProfileJson).ToListAsync(ct))
            .Select(InstitutionCovers.Read).OfType<InstitutionCovers.Cover>().Select(cover => cover.Key).ToHashSet();
        var moved = 0;
        foreach (var folder in folders.Where(Directory.Exists))
            foreach (var file in Directory.EnumerateFiles(folder))
            {
                var name = Path.GetFileName(file);
                if (keys.Contains(name) || covers.Contains(name)) continue;
                var destination = Path.Combine(target, Path.GetFileName(folder));
                Directory.CreateDirectory(destination);
                File.Move(file, Path.Combine(destination, name));
                moved++;
            }
        log.LogInformation("Moved {Count} files of removed records to {Folder}.", moved, target);
    }
}
