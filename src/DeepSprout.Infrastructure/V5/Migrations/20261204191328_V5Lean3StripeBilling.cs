using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DeepSprout.Infrastructure.V5.Migrations
{
    /// <summary>
    /// v5-lean-2 to v5-lean-3 (Phase 9, owner-approved): adds exactly three application tables for the Stripe Sandbox
    /// subscription demonstration (billing.Subscription, billing.Payment, billing.WebhookEvent), 58 + 3 = 61.
    /// No existing table, column or row changes. Down refuses to run while billing history exists.
    /// </summary>
    public partial class V5Lean3StripeBilling : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(V5Sql.RefuseHistoricalM1Database);
            migrationBuilder.EnsureSchema(
                name: "billing");

            migrationBuilder.CreateTable(
                name: "Subscription",
                schema: "billing",
                columns: table => new
                {
                    Id = table.Column<long>(type: "bigint", nullable: false)
                        .Annotation("SqlServer:Identity", "1, 1"),
                    PersonId = table.Column<long>(type: "bigint", nullable: false),
                    PlanInterval = table.Column<string>(type: "nvarchar(12)", maxLength: 12, nullable: false),
                    Status = table.Column<string>(type: "nvarchar(16)", maxLength: 16, nullable: false, defaultValueSql: "'Pending'"),
                    StripeCustomerId = table.Column<string>(type: "varchar(255)", unicode: false, maxLength: 255, nullable: false),
                    StripeCheckoutSessionId = table.Column<string>(type: "varchar(255)", unicode: false, maxLength: 255, nullable: true),
                    StripeSubscriptionId = table.Column<string>(type: "varchar(255)", unicode: false, maxLength: 255, nullable: true),
                    StripePriceId = table.Column<string>(type: "varchar(255)", unicode: false, maxLength: 255, nullable: false),
                    Currency = table.Column<string>(type: "char(3)", unicode: false, fixedLength: true, maxLength: 3, nullable: false, defaultValueSql: "'USD'"),
                    UnitAmountMinor = table.Column<int>(type: "int", nullable: false),
                    CurrentPeriodStartUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    CurrentPeriodEndUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    CancelAtPeriodEnd = table.Column<bool>(type: "bit", nullable: false, defaultValueSql: "0"),
                    CancelAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    CanceledAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    EndedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    CreatedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false, defaultValueSql: "SYSUTCDATETIME()"),
                    UpdatedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false, defaultValueSql: "SYSUTCDATETIME()")
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Subscription", x => x.Id);
                    table.CheckConstraint("CK_Subscription_Amount", "UnitAmountMinor > 0");
                    table.CheckConstraint("CK_Subscription_Currency", "Currency IN ('USD')");
                    table.CheckConstraint("CK_Subscription_Linked", "Status IN ('Pending','Expired') OR StripeSubscriptionId IS NOT NULL");
                    table.CheckConstraint("CK_Subscription_PlanInterval", "PlanInterval IN ('Monthly','Annual')");
                    table.CheckConstraint("CK_Subscription_Status", "Status IN ('Pending','Incomplete','Active','PastDue','Unpaid','Paused','Cancelled','Expired')");
                    table.ForeignKey(
                        name: "FK_Subscription_PersonId",
                        column: x => x.PersonId,
                        principalSchema: "iam",
                        principalTable: "Person",
                        principalColumn: "Id");
                });

            migrationBuilder.CreateTable(
                name: "WebhookEvent",
                schema: "billing",
                columns: table => new
                {
                    Id = table.Column<long>(type: "bigint", nullable: false)
                        .Annotation("SqlServer:Identity", "1, 1"),
                    StripeEventId = table.Column<string>(type: "varchar(255)", unicode: false, maxLength: 255, nullable: false),
                    EventType = table.Column<string>(type: "varchar(100)", unicode: false, maxLength: 100, nullable: false),
                    StripeCreatedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false),
                    Status = table.Column<string>(type: "nvarchar(12)", maxLength: 12, nullable: false, defaultValueSql: "'Received'"),
                    DeliveryCount = table.Column<int>(type: "int", nullable: false, defaultValueSql: "1"),
                    ReceivedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false),
                    ProcessedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    ErrorCategory = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: true),
                    CreatedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false, defaultValueSql: "SYSUTCDATETIME()")
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_WebhookEvent", x => x.Id);
                    table.CheckConstraint("CK_WebhookEvent_Deliveries", "DeliveryCount >= 1");
                    table.CheckConstraint("CK_WebhookEvent_Processed", "(Status IN ('Processed','Ignored') AND ProcessedAtUtc IS NOT NULL) OR (Status IN ('Received','Failed') AND ProcessedAtUtc IS NULL)");
                    table.CheckConstraint("CK_WebhookEvent_Status", "Status IN ('Received','Processed','Ignored','Failed')");
                });

            migrationBuilder.CreateTable(
                name: "Payment",
                schema: "billing",
                columns: table => new
                {
                    Id = table.Column<long>(type: "bigint", nullable: false)
                        .Annotation("SqlServer:Identity", "1, 1"),
                    SubscriptionId = table.Column<long>(type: "bigint", nullable: false),
                    StripeInvoiceId = table.Column<string>(type: "varchar(255)", unicode: false, maxLength: 255, nullable: false),
                    StripePaymentIntentId = table.Column<string>(type: "varchar(255)", unicode: false, maxLength: 255, nullable: true),
                    Status = table.Column<string>(type: "nvarchar(12)", maxLength: 12, nullable: false),
                    BillingReason = table.Column<string>(type: "nvarchar(40)", maxLength: 40, nullable: true),
                    AmountMinor = table.Column<int>(type: "int", nullable: false),
                    Currency = table.Column<string>(type: "char(3)", unicode: false, fixedLength: true, maxLength: 3, nullable: false, defaultValueSql: "'USD'"),
                    InvoiceCreatedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false),
                    PaidAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    CreatedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false, defaultValueSql: "SYSUTCDATETIME()")
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Payment", x => x.Id);
                    table.CheckConstraint("CK_Payment_Amount", "AmountMinor >= 0");
                    table.CheckConstraint("CK_Payment_Currency", "Currency IN ('USD')");
                    table.CheckConstraint("CK_Payment_Paid", "(Status = 'Paid' AND PaidAtUtc IS NOT NULL) OR (Status <> 'Paid' AND PaidAtUtc IS NULL)");
                    table.CheckConstraint("CK_Payment_Status", "Status IN ('Paid','Failed')");
                    table.ForeignKey(
                        name: "FK_Payment_SubscriptionId",
                        column: x => x.SubscriptionId,
                        principalSchema: "billing",
                        principalTable: "Subscription",
                        principalColumn: "Id");
                });

            migrationBuilder.CreateIndex(
                name: "IX_Payment_Status_PaidAtUtc",
                schema: "billing",
                table: "Payment",
                columns: new[] { "Status", "PaidAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_Payment_SubscriptionId",
                schema: "billing",
                table: "Payment",
                column: "SubscriptionId");

            migrationBuilder.CreateIndex(
                name: "UQ_Payment_StripeInvoiceId",
                schema: "billing",
                table: "Payment",
                column: "StripeInvoiceId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_Subscription_PersonId_CreatedAtUtc",
                schema: "billing",
                table: "Subscription",
                columns: new[] { "PersonId", "CreatedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_Subscription_StripeCustomerId",
                schema: "billing",
                table: "Subscription",
                column: "StripeCustomerId");

            migrationBuilder.CreateIndex(
                name: "UX_Subscription_PersonId_3",
                schema: "billing",
                table: "Subscription",
                column: "PersonId",
                unique: true,
                filter: "Status IN ('Pending','Incomplete','Active','PastDue','Unpaid','Paused')");

            migrationBuilder.CreateIndex(
                name: "UX_Subscription_StripeCheckoutSessionId_2",
                schema: "billing",
                table: "Subscription",
                column: "StripeCheckoutSessionId",
                unique: true,
                filter: "StripeCheckoutSessionId IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "UX_Subscription_StripeSubscriptionId_1",
                schema: "billing",
                table: "Subscription",
                column: "StripeSubscriptionId",
                unique: true,
                filter: "StripeSubscriptionId IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_WebhookEvent_Status_ReceivedAtUtc",
                schema: "billing",
                table: "WebhookEvent",
                columns: new[] { "Status", "ReceivedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "UQ_WebhookEvent_StripeEventId",
                schema: "billing",
                table: "WebhookEvent",
                column: "StripeEventId",
                unique: true);

            // Same application-role rule as every other V5 schema (the role exists only on databases built from the SQL script).
            migrationBuilder.Sql("IF DATABASE_PRINCIPAL_ID(N'ds_app') IS NOT NULL GRANT SELECT, INSERT, UPDATE, DELETE ON SCHEMA::[billing] TO [ds_app];");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("IF EXISTS (SELECT 1 FROM billing.Subscription) OR EXISTS (SELECT 1 FROM billing.WebhookEvent) THROW 51130, 'Billing history exists. Back it up and remove it deliberately before rolling back v5-lean-3.', 1;");
            migrationBuilder.DropTable(
                name: "Payment",
                schema: "billing");

            migrationBuilder.DropTable(
                name: "WebhookEvent",
                schema: "billing");

            migrationBuilder.DropTable(
                name: "Subscription",
                schema: "billing");

            migrationBuilder.Sql("IF SCHEMA_ID(N'billing') IS NOT NULL DROP SCHEMA [billing];");
        }
    }
}
