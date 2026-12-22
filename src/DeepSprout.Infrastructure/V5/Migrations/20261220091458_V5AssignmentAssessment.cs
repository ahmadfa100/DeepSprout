using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DeepSprout.Infrastructure.V5.Migrations
{
    /// <inheritdoc />
    public partial class V5AssignmentAssessment : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_SecureFile_Purpose",
                schema: "files",
                table: "SecureFile");

            migrationBuilder.AddColumn<string>(
                name: "RubricScoresJson",
                schema: "task",
                table: "ReviewDecision",
                type: "nvarchar(max)",
                nullable: true);

            migrationBuilder.AddColumn<decimal>(
                name: "Score",
                schema: "task",
                table: "ReviewDecision",
                type: "decimal(6,2)",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AssessmentJson",
                schema: "task",
                table: "Assignment",
                type: "nvarchar(max)",
                nullable: true);

            migrationBuilder.AddCheckConstraint(
                name: "CK_SecureFile_Purpose",
                schema: "files",
                table: "SecureFile",
                sql: "Purpose IN ('VerificationEvidence','ExcuseAttachment','SubmissionAttachment','AssignmentResource','FormAnswer','IncidentAttachment','PostImage')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ReviewDecision_RubricScoresJson_IsJson",
                schema: "task",
                table: "ReviewDecision",
                sql: "[RubricScoresJson] IS NULL OR ISJSON([RubricScoresJson]) = 1");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Assignment_AssessmentJson_IsJson",
                schema: "task",
                table: "Assignment",
                sql: "[AssessmentJson] IS NULL OR ISJSON([AssessmentJson]) = 1");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Dropping these columns would silently discard assignment rubrics, grades and Coach resource files.
            migrationBuilder.Sql("""
                IF EXISTS (SELECT 1 FROM [task].[Assignment] WHERE [AssessmentJson] IS NOT NULL) OR
                   EXISTS (SELECT 1 FROM [task].[ReviewDecision] WHERE [Score] IS NOT NULL OR [RubricScoresJson] IS NOT NULL) OR
                   EXISTS (SELECT 1 FROM [files].[SecureFile] WHERE [Purpose] = N'AssignmentResource')
                    THROW 51000, 'The previous schema cannot preserve assignment rubrics, grades or resource files. Restore a verified pre-migration backup if needed.', 1;
                """);

            migrationBuilder.DropCheckConstraint(
                name: "CK_SecureFile_Purpose",
                schema: "files",
                table: "SecureFile");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ReviewDecision_RubricScoresJson_IsJson",
                schema: "task",
                table: "ReviewDecision");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Assignment_AssessmentJson_IsJson",
                schema: "task",
                table: "Assignment");

            migrationBuilder.DropColumn(
                name: "RubricScoresJson",
                schema: "task",
                table: "ReviewDecision");

            migrationBuilder.DropColumn(
                name: "Score",
                schema: "task",
                table: "ReviewDecision");

            migrationBuilder.DropColumn(
                name: "AssessmentJson",
                schema: "task",
                table: "Assignment");

            migrationBuilder.AddCheckConstraint(
                name: "CK_SecureFile_Purpose",
                schema: "files",
                table: "SecureFile",
                sql: "Purpose IN ('VerificationEvidence','ExcuseAttachment','SubmissionAttachment','FormAnswer','IncidentAttachment','PostImage')");
        }
    }
}
