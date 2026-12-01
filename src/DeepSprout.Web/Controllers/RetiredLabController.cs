using Microsoft.AspNetCore.Mvc;

namespace DeepSprout.Web.Controllers;

[IgnoreAntiforgeryToken]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class RetiredLabController : Controller
{
    [Route("api/lab/{**path}")]
    public IActionResult Api() => StatusCode(StatusCodes.Status410Gone, new
    {
        message = "DeepSprout Lab has been retired. Its assessment API is closed."
    });

    [Route("lab.html")]
    [Route("src/pages/member/lab/{**path}")]
    public IActionResult Notice()
    {
        Response.StatusCode = StatusCodes.Status410Gone;
        return View("~/Views/Entry/RetiredLab.cshtml");
    }
}
