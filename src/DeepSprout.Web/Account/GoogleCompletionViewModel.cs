using System.ComponentModel.DataAnnotations;

namespace DeepSprout.Web.Account;

public sealed class GoogleCompletionViewModel
{
    [Required(ErrorMessage = "Enter your full name.")]
    [StringLength(160, MinimumLength = 2)]
    public string DisplayName { get; set; } = "";

    [Range(typeof(bool), "true", "true", ErrorMessage = "Accept the terms and privacy notice to create your account.")]
    public bool AcceptTerms { get; set; }

    public string Email { get; set; } = "";
    public bool Partner { get; set; }
}
