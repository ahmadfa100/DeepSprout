using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DeepSprout.Infrastructure.V5.Migrations
{
    /// <summary>
    /// v5-lean-3 to v5-lean-4 (owner-approved, 21 December 2026): adds exactly one application table,
    /// ops.PushSubscription, for Azm Web Push (61 + 1 = 62). No existing table, column or row changes.
    /// The ops schema is already granted to ds_app where that role exists.
    /// </summary>
    public partial class V5Lean4PushSubscription : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(V5Sql.RefuseHistoricalM1Database);
            migrationBuilder.CreateTable(
                name: "PushSubscription",
                schema: "ops",
                columns: table => new
                {
                    Id = table.Column<long>(type: "bigint", nullable: false)
                        .Annotation("SqlServer:Identity", "1, 1"),
                    PublicId = table.Column<Guid>(type: "uniqueidentifier", nullable: false, defaultValueSql: "NEWSEQUENTIALID()"),
                    PersonId = table.Column<long>(type: "bigint", nullable: false),
                    Endpoint = table.Column<string>(type: "varchar(800)", unicode: false, maxLength: 800, nullable: false),
                    P256dh = table.Column<string>(type: "varchar(120)", unicode: false, maxLength: 120, nullable: false),
                    Auth = table.Column<string>(type: "varchar(40)", unicode: false, maxLength: 40, nullable: false),
                    DeviceLabel = table.Column<string>(type: "nvarchar(60)", maxLength: 60, nullable: false),
                    LastNotificationId = table.Column<long>(type: "bigint", nullable: false, defaultValueSql: "0"),
                    FailureCount = table.Column<int>(type: "int", nullable: false, defaultValueSql: "0"),
                    LastSuccessAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    LastFailureAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    RevokedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    RevokeReason = table.Column<string>(type: "nvarchar(16)", maxLength: 16, nullable: true),
                    CreatedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false, defaultValueSql: "SYSUTCDATETIME()")
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PushSubscription", x => x.Id);
                    table.CheckConstraint("CK_PushSubscription_FailureCount", "FailureCount >= 0");
                    table.CheckConstraint("CK_PushSubscription_Revoked", "(RevokedAtUtc IS NULL AND RevokeReason IS NULL) OR (RevokedAtUtc IS NOT NULL AND RevokeReason IS NOT NULL)");
                    table.CheckConstraint("CK_PushSubscription_RevokeReason", "RevokeReason IN ('Unsubscribed','SignedOut','Expired','Failed','Replaced')");
                    table.ForeignKey(
                        name: "FK_PushSubscription_PersonId",
                        column: x => x.PersonId,
                        principalSchema: "iam",
                        principalTable: "Person",
                        principalColumn: "Id");
                });

            migrationBuilder.CreateIndex(
                name: "IX_PushSubscription_PersonId",
                schema: "ops",
                table: "PushSubscription",
                column: "PersonId");

            migrationBuilder.CreateIndex(
                name: "UQ_PushSubscription_Endpoint",
                schema: "ops",
                table: "PushSubscription",
                column: "Endpoint",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "UQ_PushSubscription_PublicId",
                schema: "ops",
                table: "PushSubscription",
                column: "PublicId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "PushSubscription",
                schema: "ops");
        }
    }
}
