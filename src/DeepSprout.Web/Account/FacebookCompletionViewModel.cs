using System.ComponentModel.DataAnnotations;

namespace DeepSprout.Web.Account;

public sealed class FacebookCompletionViewModel
{
    [Required(ErrorMessage = "Enter your full name.")]
    [StringLength(160, MinimumLength = 2)]
    public string DisplayName { get; set; } = "";

    // Facebook may not share an email. The person always confirms this address through DeepSprout.
    [Required(ErrorMessage = "Enter your email address.")]
    [EmailAddress(ErrorMessage = "Enter a valid email address.")]
    [StringLength(256)]
    public string Email { get; set; } = "";

    [Range(typeof(bool), "true", "true", ErrorMessage = "Accept the terms and privacy notice to create your account.")]
    public bool AcceptTerms { get; set; }

    public bool Partner { get; set; }
    public bool EmailFromFacebook { get; set; }
}
