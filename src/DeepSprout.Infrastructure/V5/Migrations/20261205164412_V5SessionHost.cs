using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace DeepSprout.Infrastructure.V5.Migrations
{
    /// <inheritdoc />
    public partial class V5SessionHost : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "HostPersonId",
                schema: "session",
                table: "Session",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "HostStaffAppointmentId",
                schema: "session",
                table: "Session",
                type: "bigint",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_Session_HostPersonId",
                schema: "session",
                table: "Session",
                column: "HostPersonId");

            migrationBuilder.CreateIndex(
                name: "IX_Session_HostStaffAppointmentId",
                schema: "session",
                table: "Session",
                column: "HostStaffAppointmentId");

            migrationBuilder.AddForeignKey(
                name: "FK_Session_HostPersonId",
                schema: "session",
                table: "Session",
                column: "HostPersonId",
                principalSchema: "iam",
                principalTable: "Person",
                principalColumn: "Id");

            migrationBuilder.AddForeignKey(
                name: "FK_Session_HostStaffAppointmentId",
                schema: "session",
                table: "Session",
                column: "HostStaffAppointmentId",
                principalSchema: "org",
                principalTable: "StaffAppointment",
                principalColumn: "Id");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Dropping the host columns would silently discard saved Session host assignments.
            migrationBuilder.Sql("""
                IF EXISTS (SELECT 1 FROM [session].[Session] WHERE [HostPersonId] IS NOT NULL OR [HostStaffAppointmentId] IS NOT NULL)
                    THROW 51000, 'The previous schema cannot preserve saved Session host assignments. Restore a verified pre-migration backup if needed.', 1;
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_Session_HostPersonId",
                schema: "session",
                table: "Session");

            migrationBuilder.DropForeignKey(
                name: "FK_Session_HostStaffAppointmentId",
                schema: "session",
                table: "Session");

            migrationBuilder.DropIndex(
                name: "IX_Session_HostPersonId",
                schema: "session",
                table: "Session");

            migrationBuilder.DropIndex(
                name: "IX_Session_HostStaffAppointmentId",
                schema: "session",
                table: "Session");

            migrationBuilder.DropColumn(
                name: "HostPersonId",
                schema: "session",
                table: "Session");

            migrationBuilder.DropColumn(
                name: "HostStaffAppointmentId",
                schema: "session",
                table: "Session");
        }
    }
}
