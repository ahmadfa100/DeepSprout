using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DeepSprout.Infrastructure.V5.Migrations
{
    /// <inheritdoc />
    public partial class V5WorkflowReconciliation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "AttachmentsJson",
                schema: "task",
                table: "SubmissionAttempt",
                type: "nvarchar(max)",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ReceiptNotes",
                schema: "task",
                table: "SubmissionAttempt",
                type: "nvarchar(800)",
                maxLength: 800,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "ReceivedAtUtc",
                schema: "task",
                table: "SubmissionAttempt",
                type: "datetime2(0)",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "ReceivedByPersonId",
                schema: "task",
                table: "SubmissionAttempt",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SubmissionMethod",
                schema: "task",
                table: "SubmissionAttempt",
                type: "nvarchar(16)",
                maxLength: 16,
                nullable: true);

            migrationBuilder.AlterColumn<string>(
                name: "ProtectedLinkRef",
                schema: "session",
                table: "Session",
                type: "nvarchar(2000)",
                maxLength: 2000,
                nullable: true,
                oldClrType: typeof(string),
                oldType: "nvarchar(300)",
                oldMaxLength: 300,
                oldNullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Description",
                schema: "session",
                table: "Session",
                type: "nvarchar(2000)",
                maxLength: 2000,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "DraftScheduleJson",
                schema: "session",
                table: "Session",
                type: "nvarchar(max)",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LocationJson",
                schema: "session",
                table: "Session",
                type: "nvarchar(max)",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "PublishWithInitiative",
                schema: "session",
                table: "Session",
                type: "bit",
                nullable: false,
                defaultValueSql: "0");

            migrationBuilder.AddColumn<long>(
                name: "InitiativeId",
                schema: "provider",
                table: "Experience",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SubmissionOptionsJson",
                schema: "task",
                table: "Assignment",
                type: "nvarchar(max)",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_SubmissionAttempt_ReceivedByPersonId",
                schema: "task",
                table: "SubmissionAttempt",
                column: "ReceivedByPersonId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_SubmissionAttempt_AttachmentsJson_IsJson",
                schema: "task",
                table: "SubmissionAttempt",
                sql: "[AttachmentsJson] IS NULL OR ISJSON([AttachmentsJson]) = 1");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Session_DraftScheduleJson_IsJson",
                schema: "session",
                table: "Session",
                sql: "[DraftScheduleJson] IS NULL OR ISJSON([DraftScheduleJson]) = 1");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Session_LocationJson_IsJson",
                schema: "session",
                table: "Session",
                sql: "[LocationJson] IS NULL OR ISJSON([LocationJson]) = 1");

            migrationBuilder.CreateIndex(
                name: "IX_Experience_InitiativeId",
                schema: "provider",
                table: "Experience",
                column: "InitiativeId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Assignment_SubmissionOptionsJson_IsJson",
                schema: "task",
                table: "Assignment",
                sql: "[SubmissionOptionsJson] IS NULL OR ISJSON([SubmissionOptionsJson]) = 1");

            migrationBuilder.AddForeignKey(
                name: "FK_Experience_InitiativeId",
                schema: "provider",
                table: "Experience",
                column: "InitiativeId",
                principalSchema: "institution",
                principalTable: "Initiative",
                principalColumn: "Id");

            migrationBuilder.AddForeignKey(
                name: "FK_SubmissionAttempt_ReceivedByPersonId",
                schema: "task",
                table: "SubmissionAttempt",
                column: "ReceivedByPersonId",
                principalSchema: "iam",
                principalTable: "Person",
                principalColumn: "Id");

            migrationBuilder.Sql("""
                IF DATABASE_PRINCIPAL_ID(N'ds_app') IS NOT NULL
                    GRANT UPDATE ON [task].[SubmissionAttempt] ([ReceivedAtUtc], [ReceivedByPersonId], [ReceiptNotes]) TO [ds_app];
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                IF EXISTS (SELECT 1 FROM [session].[Session] WHERE LEN([ProtectedLinkRef]) > 300)
                    OR EXISTS (SELECT 1 FROM [session].[Session] WHERE [Description] IS NOT NULL OR [DraftScheduleJson] IS NOT NULL
                        OR [LocationJson] IS NOT NULL OR [PublishWithInitiative] = 1)
                    OR EXISTS (SELECT 1 FROM [task].[Assignment] WHERE [SubmissionOptionsJson] IS NOT NULL)
                    OR EXISTS (SELECT 1 FROM [task].[SubmissionAttempt] WHERE [AttachmentsJson] IS NOT NULL OR [SubmissionMethod] IS NOT NULL
                        OR [ReceivedAtUtc] IS NOT NULL OR [ReceivedByPersonId] IS NOT NULL OR [ReceiptNotes] IS NOT NULL)
                    OR EXISTS (SELECT 1 FROM [provider].[Experience] WHERE [InitiativeId] IS NOT NULL)
                    THROW 51000, 'The previous schema cannot preserve saved workflow data. Restore a verified pre-migration backup if needed.', 1;
                IF DATABASE_PRINCIPAL_ID(N'ds_app') IS NOT NULL
                    REVOKE UPDATE ON [task].[SubmissionAttempt] ([ReceivedAtUtc], [ReceivedByPersonId], [ReceiptNotes]) FROM [ds_app];
                """);
            migrationBuilder.DropForeignKey(
                name: "FK_Experience_InitiativeId",
                schema: "provider",
                table: "Experience");

            migrationBuilder.DropForeignKey(
                name: "FK_SubmissionAttempt_ReceivedByPersonId",
                schema: "task",
                table: "SubmissionAttempt");

            migrationBuilder.DropIndex(
                name: "IX_SubmissionAttempt_ReceivedByPersonId",
                schema: "task",
                table: "SubmissionAttempt");

            migrationBuilder.DropCheckConstraint(
                name: "CK_SubmissionAttempt_AttachmentsJson_IsJson",
                schema: "task",
                table: "SubmissionAttempt");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Session_DraftScheduleJson_IsJson",
                schema: "session",
                table: "Session");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Session_LocationJson_IsJson",
                schema: "session",
                table: "Session");

            migrationBuilder.DropIndex(
                name: "IX_Experience_InitiativeId",
                schema: "provider",
                table: "Experience");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Assignment_SubmissionOptionsJson_IsJson",
                schema: "task",
                table: "Assignment");

            migrationBuilder.DropColumn(
                name: "AttachmentsJson",
                schema: "task",
                table: "SubmissionAttempt");

            migrationBuilder.DropColumn(
                name: "ReceiptNotes",
                schema: "task",
                table: "SubmissionAttempt");

            migrationBuilder.DropColumn(
                name: "ReceivedAtUtc",
                schema: "task",
                table: "SubmissionAttempt");

            migrationBuilder.DropColumn(
                name: "ReceivedByPersonId",
                schema: "task",
                table: "SubmissionAttempt");

            migrationBuilder.DropColumn(
                name: "SubmissionMethod",
                schema: "task",
                table: "SubmissionAttempt");

            migrationBuilder.DropColumn(
                name: "Description",
                schema: "session",
                table: "Session");

            migrationBuilder.DropColumn(
                name: "DraftScheduleJson",
                schema: "session",
                table: "Session");

            migrationBuilder.DropColumn(
                name: "LocationJson",
                schema: "session",
                table: "Session");

            migrationBuilder.DropColumn(
                name: "PublishWithInitiative",
                schema: "session",
                table: "Session");

            migrationBuilder.DropColumn(
                name: "InitiativeId",
                schema: "provider",
                table: "Experience");

            migrationBuilder.DropColumn(
                name: "SubmissionOptionsJson",
                schema: "task",
                table: "Assignment");

            migrationBuilder.AlterColumn<string>(
                name: "ProtectedLinkRef",
                schema: "session",
                table: "Session",
                type: "nvarchar(300)",
                maxLength: 300,
                nullable: true,
                oldClrType: typeof(string),
                oldType: "nvarchar(2000)",
                oldMaxLength: 2000,
                oldNullable: true);
        }
    }
}
