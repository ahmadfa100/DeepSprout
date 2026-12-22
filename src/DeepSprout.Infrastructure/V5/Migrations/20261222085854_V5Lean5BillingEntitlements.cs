using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DeepSprout.Infrastructure.V5.Migrations
{
    /// <summary>
    /// v5-lean-4 to v5-lean-5 (owner-approved, 22 December 2026): billing.Subscription and billing.Payment gain the
    /// columns needed for Organization Growth plans and JoPACC/CliQ payments, and one new table, billing.UsageCounter,
    /// holds monthly usage allowances (62 + 1 = 63). Existing Stripe rows keep their values and become
    /// PlanCode = PersonalPlus, Provider = Stripe through the column defaults. Down refuses while new-style rows exist.
    /// </summary>
    public partial class V5Lean5BillingEntitlements : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(V5Sql.RefuseHistoricalM1Database);
            migrationBuilder.DropIndex(
                name: "UX_Subscription_PersonId_3",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Subscription_Currency",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Subscription_Linked",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropIndex(
                name: "IX_Payment_SubscriptionId",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropIndex(
                name: "UQ_Payment_StripeInvoiceId",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Payment_Currency",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Payment_Status",
                schema: "billing",
                table: "Payment");

            migrationBuilder.AlterColumn<string>(
                name: "StripePriceId",
                schema: "billing",
                table: "Subscription",
                type: "varchar(255)",
                unicode: false,
                maxLength: 255,
                nullable: true,
                oldClrType: typeof(string),
                oldType: "varchar(255)",
                oldUnicode: false,
                oldMaxLength: 255);

            migrationBuilder.AlterColumn<string>(
                name: "StripeCustomerId",
                schema: "billing",
                table: "Subscription",
                type: "varchar(255)",
                unicode: false,
                maxLength: 255,
                nullable: true,
                oldClrType: typeof(string),
                oldType: "varchar(255)",
                oldUnicode: false,
                oldMaxLength: 255);

            migrationBuilder.AddColumn<long>(
                name: "OrganizationId",
                schema: "billing",
                table: "Subscription",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "PlanCode",
                schema: "billing",
                table: "Subscription",
                type: "nvarchar(24)",
                maxLength: 24,
                nullable: false,
                defaultValueSql: "'PersonalPlus'");

            migrationBuilder.AddColumn<string>(
                name: "Provider",
                schema: "billing",
                table: "Subscription",
                type: "nvarchar(12)",
                maxLength: 12,
                nullable: false,
                defaultValueSql: "'Stripe'");

            migrationBuilder.AlterColumn<string>(
                name: "StripeInvoiceId",
                schema: "billing",
                table: "Payment",
                type: "varchar(255)",
                unicode: false,
                maxLength: 255,
                nullable: true,
                oldClrType: typeof(string),
                oldType: "varchar(255)",
                oldUnicode: false,
                oldMaxLength: 255);

            migrationBuilder.AddColumn<DateTime>(
                name: "ExpiresAtUtc",
                schema: "billing",
                table: "Payment",
                type: "datetime2(3)",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "IdempotencyKey",
                schema: "billing",
                table: "Payment",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "LastCheckedAtUtc",
                schema: "billing",
                table: "Payment",
                type: "datetime2(3)",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Provider",
                schema: "billing",
                table: "Payment",
                type: "nvarchar(12)",
                maxLength: 12,
                nullable: false,
                defaultValueSql: "'Stripe'");

            migrationBuilder.AddColumn<string>(
                name: "ProviderConfirmationId",
                schema: "billing",
                table: "Payment",
                type: "varchar(64)",
                unicode: false,
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ProviderInstructionId",
                schema: "billing",
                table: "Payment",
                type: "varchar(64)",
                unicode: false,
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ProviderMessageId",
                schema: "billing",
                table: "Payment",
                type: "varchar(64)",
                unicode: false,
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ProviderResult",
                schema: "billing",
                table: "Payment",
                type: "nvarchar(40)",
                maxLength: 40,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "UsageCounter",
                schema: "billing",
                columns: table => new
                {
                    Id = table.Column<long>(type: "bigint", nullable: false)
                        .Annotation("SqlServer:Identity", "1, 1"),
                    PersonId = table.Column<long>(type: "bigint", nullable: true),
                    OrganizationId = table.Column<long>(type: "bigint", nullable: true),
                    Metric = table.Column<string>(type: "nvarchar(24)", maxLength: 24, nullable: false),
                    PeriodStart = table.Column<DateOnly>(type: "date", nullable: false),
                    Used = table.Column<int>(type: "int", nullable: false, defaultValueSql: "0"),
                    LastUsedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: true),
                    CreatedAtUtc = table.Column<DateTime>(type: "datetime2(3)", nullable: false, defaultValueSql: "SYSUTCDATETIME()")
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UsageCounter", x => x.Id);
                    table.CheckConstraint("CK_UsageCounter_Metric", "Metric IN ('AzmRequest','AzmVoiceSeconds')");
                    table.CheckConstraint("CK_UsageCounter_Owner", "(PersonId IS NOT NULL AND OrganizationId IS NULL) OR (PersonId IS NULL AND OrganizationId IS NOT NULL)");
                    table.CheckConstraint("CK_UsageCounter_PeriodStart", "DAY(PeriodStart) = 1");
                    table.CheckConstraint("CK_UsageCounter_Used", "Used >= 0");
                    table.ForeignKey(
                        name: "FK_UsageCounter_OrganizationId",
                        column: x => x.OrganizationId,
                        principalSchema: "org",
                        principalTable: "Organization",
                        principalColumn: "Id");
                    table.ForeignKey(
                        name: "FK_UsageCounter_PersonId",
                        column: x => x.PersonId,
                        principalSchema: "iam",
                        principalTable: "Person",
                        principalColumn: "Id");
                });

            migrationBuilder.CreateIndex(
                name: "IX_Subscription_OrganizationId_CreatedAtUtc",
                schema: "billing",
                table: "Subscription",
                columns: new[] { "OrganizationId", "CreatedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "UX_Subscription_OrganizationId_4",
                schema: "billing",
                table: "Subscription",
                column: "OrganizationId",
                unique: true,
                filter: "OrganizationId IS NOT NULL AND Status IN ('Pending','Incomplete','Active','PastDue','Unpaid','Paused')");

            migrationBuilder.CreateIndex(
                name: "UX_Subscription_PersonId_3",
                schema: "billing",
                table: "Subscription",
                column: "PersonId",
                unique: true,
                filter: "OrganizationId IS NULL AND Status IN ('Pending','Incomplete','Active','PastDue','Unpaid','Paused')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Subscription_Currency",
                schema: "billing",
                table: "Subscription",
                sql: "Currency IN ('USD','JOD')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Subscription_Linked",
                schema: "billing",
                table: "Subscription",
                sql: "Status IN ('Pending','Expired') OR Provider = 'JoPACC' OR StripeSubscriptionId IS NOT NULL");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Subscription_PlanCode",
                schema: "billing",
                table: "Subscription",
                sql: "(PlanCode = 'PersonalPlus' AND OrganizationId IS NULL) OR (PlanCode = 'OrganizationGrowth' AND OrganizationId IS NOT NULL)");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Subscription_Provider",
                schema: "billing",
                table: "Subscription",
                sql: "(Provider = 'Stripe' AND Currency = 'USD' AND StripeCustomerId IS NOT NULL AND StripePriceId IS NOT NULL) OR (Provider = 'JoPACC' AND Currency = 'JOD' AND StripeCustomerId IS NULL AND StripePriceId IS NULL AND StripeCheckoutSessionId IS NULL AND StripeSubscriptionId IS NULL)");

            migrationBuilder.CreateIndex(
                name: "IX_Payment_SubscriptionId_InvoiceCreatedAtUtc",
                schema: "billing",
                table: "Payment",
                columns: new[] { "SubscriptionId", "InvoiceCreatedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "UX_Payment_IdempotencyKey_2",
                schema: "billing",
                table: "Payment",
                column: "IdempotencyKey",
                unique: true,
                filter: "IdempotencyKey IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "UX_Payment_ProviderMessageId_3",
                schema: "billing",
                table: "Payment",
                column: "ProviderMessageId",
                unique: true,
                filter: "ProviderMessageId IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "UX_Payment_StripeInvoiceId_1",
                schema: "billing",
                table: "Payment",
                column: "StripeInvoiceId",
                unique: true,
                filter: "StripeInvoiceId IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "UX_Payment_SubscriptionId_4",
                schema: "billing",
                table: "Payment",
                column: "SubscriptionId",
                unique: true,
                filter: "Status = 'Pending'");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Payment_Currency",
                schema: "billing",
                table: "Payment",
                sql: "Currency IN ('USD','JOD')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Payment_Provider",
                schema: "billing",
                table: "Payment",
                sql: "(Provider = 'Stripe' AND Currency = 'USD' AND StripeInvoiceId IS NOT NULL AND IdempotencyKey IS NULL AND Status IN ('Paid','Failed')) OR (Provider = 'JoPACC' AND Currency = 'JOD' AND StripeInvoiceId IS NULL AND StripePaymentIntentId IS NULL AND IdempotencyKey IS NOT NULL)");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Payment_Status",
                schema: "billing",
                table: "Payment",
                sql: "Status IN ('Pending','Paid','Failed','Cancelled','Expired')");

            migrationBuilder.CreateIndex(
                name: "UX_UsageCounter_OrganizationId_Metric_PeriodStart_2",
                schema: "billing",
                table: "UsageCounter",
                columns: new[] { "OrganizationId", "Metric", "PeriodStart" },
                unique: true,
                filter: "OrganizationId IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "UX_UsageCounter_PersonId_Metric_PeriodStart_1",
                schema: "billing",
                table: "UsageCounter",
                columns: new[] { "PersonId", "Metric", "PeriodStart" },
                unique: true,
                filter: "PersonId IS NOT NULL");

            migrationBuilder.AddForeignKey(
                name: "FK_Subscription_OrganizationId",
                schema: "billing",
                table: "Subscription",
                column: "OrganizationId",
                principalSchema: "org",
                principalTable: "Organization",
                principalColumn: "Id");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Organization, JoPACC and usage rows cannot be represented in v5-lean-4: never drop them silently.
            migrationBuilder.Sql("IF EXISTS (SELECT 1 FROM billing.Subscription WHERE OrganizationId IS NOT NULL OR Provider <> 'Stripe') OR EXISTS (SELECT 1 FROM billing.Payment WHERE Provider <> 'Stripe') OR EXISTS (SELECT 1 FROM billing.UsageCounter) THROW 51150, 'Organization, JoPACC or usage history exists. Back it up and remove it deliberately before rolling back v5-lean-5.', 1;");
            migrationBuilder.DropForeignKey(
                name: "FK_Subscription_OrganizationId",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropTable(
                name: "UsageCounter",
                schema: "billing");

            migrationBuilder.DropIndex(
                name: "IX_Subscription_OrganizationId_CreatedAtUtc",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropIndex(
                name: "UX_Subscription_OrganizationId_4",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropIndex(
                name: "UX_Subscription_PersonId_3",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Subscription_Currency",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Subscription_Linked",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Subscription_PlanCode",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Subscription_Provider",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropIndex(
                name: "IX_Payment_SubscriptionId_InvoiceCreatedAtUtc",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropIndex(
                name: "UX_Payment_IdempotencyKey_2",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropIndex(
                name: "UX_Payment_ProviderMessageId_3",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropIndex(
                name: "UX_Payment_StripeInvoiceId_1",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropIndex(
                name: "UX_Payment_SubscriptionId_4",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Payment_Currency",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Payment_Provider",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Payment_Status",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropColumn(
                name: "OrganizationId",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropColumn(
                name: "PlanCode",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropColumn(
                name: "Provider",
                schema: "billing",
                table: "Subscription");

            migrationBuilder.DropColumn(
                name: "ExpiresAtUtc",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropColumn(
                name: "IdempotencyKey",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropColumn(
                name: "LastCheckedAtUtc",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropColumn(
                name: "Provider",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropColumn(
                name: "ProviderConfirmationId",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropColumn(
                name: "ProviderInstructionId",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropColumn(
                name: "ProviderMessageId",
                schema: "billing",
                table: "Payment");

            migrationBuilder.DropColumn(
                name: "ProviderResult",
                schema: "billing",
                table: "Payment");

            migrationBuilder.AlterColumn<string>(
                name: "StripePriceId",
                schema: "billing",
                table: "Subscription",
                type: "varchar(255)",
                unicode: false,
                maxLength: 255,
                nullable: false,
                defaultValue: "",
                oldClrType: typeof(string),
                oldType: "varchar(255)",
                oldUnicode: false,
                oldMaxLength: 255,
                oldNullable: true);

            migrationBuilder.AlterColumn<string>(
                name: "StripeCustomerId",
                schema: "billing",
                table: "Subscription",
                type: "varchar(255)",
                unicode: false,
                maxLength: 255,
                nullable: false,
                defaultValue: "",
                oldClrType: typeof(string),
                oldType: "varchar(255)",
                oldUnicode: false,
                oldMaxLength: 255,
                oldNullable: true);

            migrationBuilder.AlterColumn<string>(
                name: "StripeInvoiceId",
                schema: "billing",
                table: "Payment",
                type: "varchar(255)",
                unicode: false,
                maxLength: 255,
                nullable: false,
                defaultValue: "",
                oldClrType: typeof(string),
                oldType: "varchar(255)",
                oldUnicode: false,
                oldMaxLength: 255,
                oldNullable: true);

            migrationBuilder.CreateIndex(
                name: "UX_Subscription_PersonId_3",
                schema: "billing",
                table: "Subscription",
                column: "PersonId",
                unique: true,
                filter: "Status IN ('Pending','Incomplete','Active','PastDue','Unpaid','Paused')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Subscription_Currency",
                schema: "billing",
                table: "Subscription",
                sql: "Currency IN ('USD')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Subscription_Linked",
                schema: "billing",
                table: "Subscription",
                sql: "Status IN ('Pending','Expired') OR StripeSubscriptionId IS NOT NULL");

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

            migrationBuilder.AddCheckConstraint(
                name: "CK_Payment_Currency",
                schema: "billing",
                table: "Payment",
                sql: "Currency IN ('USD')");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Payment_Status",
                schema: "billing",
                table: "Payment",
                sql: "Status IN ('Paid','Failed')");
        }
    }
}
