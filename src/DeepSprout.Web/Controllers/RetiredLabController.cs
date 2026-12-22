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

    [AcceptVerbs("GET", "HEAD", Route = "lab.html")]
    [AcceptVerbs("GET", "HEAD", Route = "src/pages/member/lab/{**path}")]
    public IActionResult RedirectToNotice() => LocalRedirectPermanent(Url.Content("~/lab") + Request.QueryString);

    [Route("lab")]
    public IActionResult Notice()
    {
        Response.StatusCode = StatusCodes.Status410Gone;
        return View("~/Views/Entry/RetiredLab.cshtml");
    }
}
