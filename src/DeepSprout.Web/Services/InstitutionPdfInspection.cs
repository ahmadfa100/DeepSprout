using System.Diagnostics;
using System.Globalization;
using System.Text;
using PdfSharp.Logging;
using PdfSharp.Pdf;
using PdfSharp.Pdf.Advanced;
using PdfSharp.Pdf.IO;
using PdfSharp.Pdf.Security;

namespace DeepSprout.Web.Services;

internal sealed class InstitutionPdfInspection
{
    internal const string WorkerArgument = "--inspect-institution-pdf";
    internal enum Result { Accepted, Invalid, Encrypted, ActiveContent, Attachment, UnsafeLink, Limit, Unavailable }

    private static readonly HashSet<string> StaticAnnotations =
    [
        "/Text", "/Link", "/FreeText", "/Line", "/Square", "/Circle", "/Polygon", "/PolyLine",
        "/Highlight", "/Underline", "/Squiggly", "/StrikeOut", "/Stamp", "/Caret", "/Ink",
        "/Popup", "/Widget", "/Redact", "/Watermark", "/PrinterMark", "/TrapNet"
    ];

    // PDFsharp parses object streams eagerly. Isolate that work from the web process so a
    // malformed file can exhaust neither the web process's managed heap nor its parser stack.
    internal static async Task<Result> Run(byte[] bytes, CancellationToken ct)
    {
        var assembly = typeof(InstitutionPdfInspection).Assembly;
        var applicationName = assembly.GetName().Name!;
        var executable = Environment.ProcessPath ?? "dotnet";
        var appHost = Path.GetFileNameWithoutExtension(executable).Equals(applicationName, StringComparison.OrdinalIgnoreCase)
            || assembly.Location.Length == 0;
        if (!appHost && !Path.GetFileNameWithoutExtension(executable).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
        {
            // IIS can host ASP.NET in its own executable.
            var publishedHost = Path.Combine(AppContext.BaseDirectory, applicationName + (OperatingSystem.IsWindows() ? ".exe" : ""));
            appHost = File.Exists(publishedHost);
            executable = appHost ? publishedHost : "dotnet";
        }
        using var process = new Process
        {
            StartInfo = new ProcessStartInfo(executable)
            {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            }
        };
        if (!appHost) process.StartInfo.ArgumentList.Add(assembly.Location);
        process.StartInfo.ArgumentList.Add(WorkerArgument);
        process.StartInfo.Environment["DOTNET_GCHeapHardLimit"] = "0x08000000";
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(8));
        try
        {
            if (!process.Start()) return Result.Unavailable;
        }
        catch (System.ComponentModel.Win32Exception) { return Result.Unavailable; }

        try
        {
            var sent = SendBytes(process, bytes, deadline.Token);
            await Task.WhenAll(sent,
                process.StandardOutput.BaseStream.CopyToAsync(Stream.Null, deadline.Token),
                process.StandardError.BaseStream.CopyToAsync(Stream.Null, deadline.Token),
                process.WaitForExitAsync(deadline.Token));
            if (!Enum.IsDefined(typeof(Result), process.ExitCode)) return Result.Unavailable;
            var result = (Result)process.ExitCode;
            return result == Result.Accepted && !await sent ? Result.Unavailable : result;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return Result.Limit; }
        finally
        {
            if (!process.HasExited)
            {
                try { process.Kill(entireProcessTree: true); }
                catch (InvalidOperationException) when (process.HasExited) { }
                await process.WaitForExitAsync(CancellationToken.None);
            }
        }
    }

    internal static async Task<bool> SendBytes(Process process, byte[] bytes, CancellationToken ct)
    {
        try
        {
            await process.StandardInput.BaseStream.WriteAsync(bytes, ct);
            return true;
        }
        catch (IOException) { return false; }
        finally { process.StandardInput.Close(); }
    }

    internal static Result Inspect(Stream input)
    {
        try
        {
            var bytes = new byte[InstitutionEvidence.MaxBytes + 1];
            var length = input.ReadAtLeast(bytes, bytes.Length, throwOnEndOfStream: false);
            if (length > InstitutionEvidence.MaxBytes) return Result.Limit;
            if (!HasPdfFrame(bytes.AsSpan(0, length))) return Result.Invalid;

            var diagnostic = new ReaderDiagnostic();
            LogHost.Factory = diagnostic;
            using var stream = new MemoryStream(bytes, 0, length, writable: false);
            using var document = PdfReader.Open(stream, PdfDocumentOpenMode.Import,
                password => password.Abort = true, new PdfReaderOptions
                {
                    InvalidStreamLength = PdfReaderProblemBehavior.ThrowException,
                    ReferenceToUndefinedObject = PdfReaderProblemBehavior.ThrowException,
                    IssuesWithDecryption = PdfReaderProblemBehavior.ThrowException
                });
            if (document is null) return Result.Encrypted;
            if (diagnostic.HasError) return Result.Invalid;
            var objects = document.Internals.GetAllObjects();
            if (objects.Length > 20_000) return Result.Limit;
            if (objects.Any(item => item is PdfStandardSecurityHandler)) return Result.Encrypted;
            if (document.Internals.Catalog is not { } catalog || Name(catalog.Elements["/Type"]) != "/Catalog" ||
                Resolve(catalog.Elements["/Pages"]) is not PdfDictionary pages || Name(pages.Elements["/Type"]) != "/Pages")
                return Result.Invalid;

            var inspection = new InstitutionPdfInspection();
            CheckPageTree(pages);
            inspection.CheckCatalog(catalog);
            foreach (var item in objects) inspection.Visit(item, 0);
            return diagnostic.HasError ? Result.Invalid : Result.Accepted;
        }
        catch (Rejected rejected) { return rejected.Category; }
        catch (OutOfMemoryException) { return Result.Limit; }
        catch (Exception) { return Result.Invalid; }
    }

    private static bool HasPdfFrame(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < 40 || !bytes.StartsWith("%PDF-"u8) || bytes[5] is not ((byte)'1' or (byte)'2') ||
            bytes[6] != '.' || bytes[7] is < (byte)'0' or > (byte)'9' || bytes[8] is not ((byte)'\n' or (byte)'\r'))
            return false;
        // Check the final PDF framing only. The reader resolves and verifies the cross-references.
        var tail = Encoding.ASCII.GetString(bytes[^Math.Min(bytes.Length, 1024)..]).TrimEnd(' ', '\t', '\r', '\n', '\f', '\0');
        if (!tail.EndsWith("%%EOF", StringComparison.Ordinal)) return false;
        var start = tail.LastIndexOf("startxref", StringComparison.Ordinal);
        return start >= 0 && start + 9 < tail.Length - 5 &&
            int.TryParse(tail.AsSpan(start + 9, tail.Length - 5 - (start + 9)).Trim(),
                NumberStyles.None, CultureInfo.InvariantCulture, out var offset) && offset >= 9 && offset < bytes.Length;
    }

    private void CheckCatalog(PdfDictionary catalog)
    {
        if (Resolve(catalog.Elements["/Names"]) is PdfDictionary names)
        {
            if (Has(names, "/EmbeddedFiles")) throw new Rejected(Result.Attachment);
            if (Has(names, "/JavaScript")) throw new Rejected(Result.ActiveContent);
        }
        if (Resolve(catalog.Elements["/AcroForm"]) is PdfDictionary form && Has(form, "/XFA"))
            throw new Rejected(Result.ActiveContent);
        if (Resolve(catalog.Elements["/Outlines"]) is PdfDictionary outlines)
            CheckOutlines(outlines);
        if (Resolve(catalog.Elements["/OpenAction"]) is PdfItem opening)
        {
            if (opening is PdfDictionary) CheckAction(opening, automatic: true, 0);
            else CheckDestination(opening);
        }
    }

    private static void CheckPageTree(PdfDictionary root)
    {
        var seen = new HashSet<PdfDictionary>(ReferenceEqualityComparer.Instance);
        var pages = CountPages(root, 0);
        if (pages == 0) throw new Rejected(Result.Invalid);

        int CountPages(PdfDictionary node, int depth)
        {
            if (!seen.Add(node)) throw new Rejected(Result.Invalid);
            if (depth > 64 || seen.Count > 5000) throw new Rejected(Result.Limit);
            if (Name(node.Elements["/Type"]) == "/Page") return 1;
            if (Name(node.Elements["/Type"]) != "/Pages" || Resolve(node.Elements["/Kids"]) is not PdfArray kids ||
                Resolve(node.Elements["/Count"]) is not PdfInteger count)
                throw new Rejected(Result.Invalid);
            var total = 0;
            foreach (var item in kids.Elements)
            {
                if (Resolve(item) is not PdfDictionary child || Resolve(child.Elements["/Parent"]) != node)
                    throw new Rejected(Result.Invalid);
                total += CountPages(child, depth + 1);
                if (total > 1000) throw new Rejected(Result.Limit);
            }
            if (total != count.Value) throw new Rejected(Result.Invalid);
            return total;
        }
    }

    private void CheckOutlines(PdfDictionary outlines)
    {
        var seen = new HashSet<PdfDictionary>(ReferenceEqualityComparer.Instance);
        var pending = new Stack<PdfItem>();
        if (Resolve(outlines.Elements["/First"]) is { } first) pending.Push(first);
        while (pending.TryPop(out var item))
        {
            if (item is not PdfDictionary entry || !seen.Add(entry)) throw new Rejected(Result.Invalid);
            if (seen.Count > 10_000) throw new Rejected(Result.Limit);
            if (Has(entry, "/A")) CheckAction(entry.Elements["/A"], automatic: false, 0);
            if (Has(entry, "/Dest")) CheckDestination(entry.Elements["/Dest"]);
            if (Resolve(entry.Elements["/First"]) is { } child) pending.Push(child);
            if (Resolve(entry.Elements["/Next"]) is { } sibling) pending.Push(sibling);
        }
    }

    private int visited;
    private void Visit(PdfItem? item, int depth)
    {
        if (++visited > 200_000 || depth > 64) throw new Rejected(Result.Limit);
        // Each indirect object is visited from the cross-reference table.
        if (item is PdfArray array)
        {
            foreach (var child in array.Elements) Visit(child, depth + 1);
        }
        else if (item is PdfDictionary dictionary)
        {
            var type = Name(dictionary.Elements["/Type"]);
            var subtype = Name(dictionary.Elements["/Subtype"]);
            var action = Name(dictionary.Elements["/S"]);
            if (type is "/EmbeddedFile" or "/Filespec" || subtype == "/FileAttachment" ||
                Has(dictionary, "/EF") || Has(dictionary, "/AF") || Has(dictionary, "/Collection") ||
                (dictionary.Stream is not null && Has(dictionary, "/F")))
                throw new Rejected(Result.Attachment);
            if (Has(dictionary, "/AA") || action is "/JavaScript" or "/Launch" ||
                subtype is "/RichMedia" or "/Movie" or "/Screen" or "/Sound" or "/3D" or "/Projection")
                throw new Rejected(Result.ActiveContent);
            if (type == "/Catalog") CheckCatalog(dictionary);
            if (type == "/Action") CheckAction(dictionary, automatic: false, 0);
            if (type == "/Annot" || (subtype is not null && StaticAnnotations.Contains(subtype)))
                CheckAnnotation(dictionary);
            if (type == "/Page" && Resolve(dictionary.Elements["/Annots"]) is PdfItem annotations)
            {
                if (annotations is not PdfArray list) throw new Rejected(Result.Invalid);
                foreach (var child in list.Elements) CheckAnnotation(Resolve(child));
            }
            foreach (var child in dictionary.Elements.Values) Visit(child, depth + 1);
        }
    }

    private void CheckAnnotation(PdfItem? item)
    {
        if (item is not PdfDictionary annotation) throw new Rejected(Result.Invalid);
        var subtype = Name(annotation.Elements["/Subtype"]);
        if (subtype == "/FileAttachment") throw new Rejected(Result.Attachment);
        if (subtype is null || !StaticAnnotations.Contains(subtype) || Has(annotation, "/PA"))
            throw new Rejected(Result.ActiveContent);
        if (Has(annotation, "/A"))
        {
            if (subtype != "/Link") throw new Rejected(Result.ActiveContent);
            CheckAction(annotation.Elements["/A"], automatic: false, 0);
        }
        if (Has(annotation, "/Dest")) CheckDestination(annotation.Elements["/Dest"]);
    }

    private void CheckAction(PdfItem? item, bool automatic, int depth)
    {
        if (++visited > 200_000 || depth > 24) throw new Rejected(Result.Limit);
        if (Resolve(item) is not PdfDictionary action || action.Stream is not null) throw new Rejected(Result.Invalid);
        switch (Name(action.Elements["/S"]))
        {
            case "/GoTo":
                CheckDestination(action.Elements["/D"]);
                break;
            case "/Named" when Name(action.Elements["/N"]) is "/NextPage" or "/PrevPage" or "/FirstPage" or "/LastPage":
                break;
            case "/URI" when !automatic:
                CheckUri(action.Elements["/URI"]);
                break;
            default:
                throw new Rejected(Result.ActiveContent);
        }
        if (Resolve(action.Elements["/Next"]) is PdfItem next)
        {
            if (next is PdfArray chain)
                foreach (var step in chain.Elements) CheckAction(step, automatic, depth + 1);
            else CheckAction(next, automatic, depth + 1);
        }
    }

    private static void CheckDestination(PdfItem? item)
    {
        item = Resolve(item);
        if (item is PdfName or PdfNameObject or PdfString or PdfStringObject) return;
        if (item is not PdfArray destination || destination.Elements.Count < 2 ||
            Resolve(destination.Elements[0]) is not PdfDictionary page || Name(page.Elements["/Type"]) != "/Page")
            throw new Rejected(Result.Invalid);
        var mode = Name(destination.Elements[1]);
        var coordinates = mode switch
        {
            "/Fit" or "/FitB" => 0,
            "/FitH" or "/FitV" or "/FitBH" or "/FitBV" => 1,
            "/XYZ" => 3,
            "/FitR" => 4,
            _ => -1
        };
        if (destination.Elements.Count != coordinates + 2 ||
            destination.Elements.Skip(2).Any(value => Resolve(value) is not (null or PdfInteger or PdfReal)))
            throw new Rejected(Result.Invalid);
    }

    private static void CheckUri(PdfItem? item)
    {
        var value = Resolve(item) switch { PdfString text => text.Value, PdfStringObject text => text.Value, _ => null };
        if (string.IsNullOrEmpty(value) || value.Any(c => char.IsControl(c) || char.IsWhiteSpace(c) || c == '\\') ||
            !Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            !(uri.Scheme is "http" or "https" && uri.Host.Length > 0 && uri.UserInfo.Length == 0 ||
              uri.Scheme == "mailto" && value.Length > "mailto:".Length))
            throw new Rejected(Result.UnsafeLink);
    }

    private static PdfItem? Resolve(PdfItem? item)
    {
        if (item is PdfReference reference) item = reference.Value;
        return item is PdfNull ? null : item;
    }

    private static bool Has(PdfDictionary dictionary, string key) => Resolve(dictionary.Elements[key]) is not null;
    private static string? Name(PdfItem? item) =>
        Resolve(item) switch { PdfName name => name.Value, PdfNameObject name => name.Value, _ => null };

    private sealed class Rejected(Result category) : Exception
    {
        internal Result Category { get; } = category;
    }

    private sealed class ReaderDiagnostic : ILogger, ILoggerFactory
    {
        internal bool HasError { get; private set; }
        public ILogger CreateLogger(string categoryName) => this;
        public void AddProvider(ILoggerProvider provider) { }
        public void Dispose() { }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => level is >= LogLevel.Warning and < LogLevel.None;
        public void Log<TState>(LogLevel level, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) => HasError |= IsEnabled(level);
    }
}
