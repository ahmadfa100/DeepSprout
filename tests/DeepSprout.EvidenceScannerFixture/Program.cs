// Test-only ClamAV stand-in. The integration test exercises the real process/byte/cleanup
// contract without treating this executable as an antivirus engine.
const string tempOption = "--tempdir=";
var scratch = args.SingleOrDefault(argument => argument.StartsWith(tempOption, StringComparison.Ordinal));
if (scratch is null || !args.Contains("--alert-encrypted=yes") ||
    !args.Contains("--alert-exceeds-max=yes") || !args.Contains("--alert-macros=yes")) return 2;
var document = File.ReadAllBytes(args.Last()).AsSpan();
if (!document.StartsWith("%PDF-"u8)) return 2;
File.WriteAllText(Path.Combine(scratch[tempOption.Length..], "test-scan.tmp"), "synthetic scanner scratch file");
if (document.IndexOf("Fixture scanner rejection"u8) >= 0)
{
    Console.WriteLine(args.Last() + ": Test fixture FOUND");
    return 1;
}
Console.WriteLine(args.Last() + ": OK");
return 0;
