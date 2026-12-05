using System.ComponentModel.DataAnnotations;

namespace DeepSprout.Web.Services;

public sealed record SubmissionOptions(string[] Methods,
    [MaxLength(2000)] string? ResourceUrl = null,
    [MaxLength(2000)] string? DeliveryInstructions = null,
    [MaxLength(500)] string? DeliveryLocation = null,
    [MaxLength(200)] string? DeliveryRecipient = null,
    DateTimeOffset? DeliveryDeadline = null)
{
    internal string? Error()
    {
        if (Methods is not { Length: >= 1 and <= 5 } ||
            Methods.Any(method => method is not ("Written" or "File" or "Image" or "Link" or "Physical")) ||
            Methods.Distinct().Count() != Methods.Length)
            return "Choose one or more supported submission methods.";
        if (!string.IsNullOrWhiteSpace(ResourceUrl) && SafeLink(ResourceUrl) == null)
            return "Use an HTTPS resource link.";
        if (Methods.Contains("Physical") &&
            (string.IsNullOrWhiteSpace(DeliveryInstructions) || string.IsNullOrWhiteSpace(DeliveryLocation) ||
             string.IsNullOrWhiteSpace(DeliveryRecipient)))
            return "Enter physical delivery instructions, a location and a recipient.";
        return null;
    }

    internal static string? SafeLink(string? value) =>
        value is { Length: <= 2000 } && !value.Any(char.IsControl) && !value.Contains('\\') &&
        Uri.TryCreate(value.Trim(), UriKind.Absolute, out var url) && url.Scheme == Uri.UriSchemeHttps &&
        url.UserInfo.Length == 0 && url.Host.Length > 0 ? url.AbsoluteUri : null;
}
