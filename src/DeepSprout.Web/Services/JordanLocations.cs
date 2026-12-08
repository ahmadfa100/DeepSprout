namespace DeepSprout.Web.Services;

/// <summary>
/// The first release is Jordan-focused: an Institution is always in Jordan and is located by one of
/// Jordan's 12 governorates. Activity locations are separate and may be in another governorate.
/// </summary>
public static class JordanLocations
{
    public const string CountryCode = "JO";

    public sealed record Governorate(string Name, string ArabicName);

    // Jordan Ministry of Interior — Governorates and Sectors.
    public static readonly Governorate[] Governorates =
    [
        new("Amman", "العاصمة عمّان"),
        new("Irbid", "إربد"),
        new("Zarqa", "الزرقاء"),
        new("Balqa", "البلقاء"),
        new("Madaba", "مادبا"),
        new("Mafraq", "المفرق"),
        new("Jerash", "جرش"),
        new("Ajloun", "عجلون"),
        new("Karak", "الكرك"),
        new("Tafilah", "الطفيلة"),
        new("Ma'an", "معان"),
        new("Aqaba", "العقبة")
    ];

    public static bool IsGovernorate(string? name) => Governorates.Any(governorate => governorate.Name == name);
}
