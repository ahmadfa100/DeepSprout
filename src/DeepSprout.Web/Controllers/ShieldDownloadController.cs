using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;

namespace DeepSprout.Web.Controllers;

// "Download extension" on the Digital Shield page. The ZIP holds only the extension's own
// runtime files, so it contains no account data and is safe to serve without signing in.
public sealed class ShieldDownloadController(ShieldExtensionPackage package) : Controller
{
    [HttpGet(ShieldExtensionPackage.DownloadPath)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult Download()
    {
        if (!package.Available) return NotFound("The Digital Shield extension is not included in this build.");
        return File(package.Zip, "application/zip", ShieldExtensionPackage.FileName);
    }
}
