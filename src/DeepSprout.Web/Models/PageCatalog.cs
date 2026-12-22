using System.Text.Json;

namespace DeepSprout.Web.Models;

public sealed record PageRoute(string Path, string View, string[]? Aliases);

public sealed class PageCatalog
{
    private readonly Dictionary<string, string> _views;

    public PageCatalog(IWebHostEnvironment environment)
    {
        var manifestPath = Path.Combine(environment.ContentRootPath, "page-routes.json");
        Routes = JsonSerializer.Deserialize<PageRoute[]>(
            File.ReadAllText(manifestPath),
            new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            ?? throw new InvalidOperationException("The MVC page manifest is empty.");
        _views = Routes.ToDictionary(route => route.Path, route => route.View,
            StringComparer.OrdinalIgnoreCase);
    }

    public IReadOnlyList<PageRoute> Routes { get; }

    public bool TryGetView(string path, out string view) => _views.TryGetValue(path, out view!);
}
