<#
.SYNOPSIS
  Starts DeepSprout for local development: Ollama, the Azm audio service and the ASP.NET Core app.

.DESCRIPTION
  One command for the owner's Windows machine (Windows PowerShell 5.1 or PowerShell 7):

      powershell -ExecutionPolicy Bypass -File scripts\start-deepsprout.ps1

  It checks each requirement and explains clearly what is wrong instead of failing later:
    1. dotnet, python and SQL Server are available, and the HTTPS port is free (a busy port was the cause of
       the earlier "exit code 127": an old server still held the port and Kestrel could not bind).
    2. The shared audio key AZM_AUDIO_KEY exists (created once as a user environment variable if missing).
    3. Web Push VAPID keys exist in this project's User Secrets (created once if missing, never printed and
       never written to the repository).
    4. Ollama answers on 127.0.0.1:11434 (started if it is installed but not running) and has the chat model.
    5. The Azm audio service answers on 127.0.0.1:8765 (started in the background if not running).
    6. The database exists and has every migration. The script never migrates or changes a database itself.
  Then it runs the web app in this window and restarts it after changes to MVC code or the route manifest.
  Press Ctrl+C to stop. The services this script started are stopped too.
  AI and audio are optional: if they cannot start, DeepSprout still runs and Azm says it is offline.

.PARAMETER Port            HTTPS port for the web app (default 7443, the launch profile port).
.PARAMETER Database        Database name to use instead of the one in appsettings.Development.json.
.PARAMETER NoAudio         Do not start the audio service.
.PARAMETER NoAi            Do not start Ollama.
.PARAMETER Whisper         Whisper model folder for the audio service (base.en or small.en).
#>
[CmdletBinding()]
param(
    [int]$Port = 7443,
    [string]$Database,
    [switch]$NoAudio,
    [switch]$NoAi,
    [ValidateSet('base.en', 'small.en')][string]$Whisper = 'base.en'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$web = Join-Path $root 'src\DeepSprout.Web'
$logs = Join-Path $env:LOCALAPPDATA 'DeepSprout\logs'
$secretsId = '4180b84a-6c5a-4187-b594-a9a0a7aeec28'   # <UserSecretsId> in DeepSprout.Web.csproj
$chatModel = 'qwen3.5:4b'
$started = @()

function Say([string]$text) { Write-Host "  $text" }
function Ok([string]$text) { Write-Host "  [ok] $text" -ForegroundColor Green }
function Warn([string]$text) { Write-Host "  [!]  $text" -ForegroundColor Yellow }
function Fail([string]$text) { Write-Host "  [x]  $text" -ForegroundColor Red; exit 1 }

function Test-Url([string]$url, [hashtable]$headers = @{}) {
    try {
        $response = Invoke-WebRequest -Uri $url -Headers $headers -UseBasicParsing -TimeoutSec 3
        return [int]$response.StatusCode
    } catch [System.Net.WebException] {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    } catch { return 0 }
}

function Wait-Url([string]$url, [hashtable]$headers, [int]$seconds) {
    for ($i = 0; $i -lt $seconds; $i++) {
        if ((Test-Url $url $headers) -eq 200) { return $true }
        Start-Sleep -Seconds 1
    }
    return $false
}

Write-Host ''
Write-Host 'DeepSprout local start' -ForegroundColor Cyan
New-Item -ItemType Directory -Force $logs | Out-Null

# ---- 1. Tools, port, SQL Server ------------------------------------------------------------------
if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) { Fail 'The .NET SDK (dotnet) is not installed or not on PATH. Install .NET 10 SDK.' }
Ok 'dotnet found'

$listener = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
    $owner = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
    Fail ("Port $Port is already in use by process {0} ({1}). Stop that server first (for example close its window or press Ctrl+C in it), or start on another port with -Port 7450." -f $listener.OwningProcess, $owner.ProcessName)
}
Ok "port $Port is free"

$devSettings = Get-Content (Join-Path $web 'appsettings.Development.json') -Raw | ConvertFrom-Json
$connection = $devSettings.ConnectionStrings.DeepSprout
if ($Database) {
    $connection = $connection -replace 'Database=[^;]+', "Database=$Database"
    $env:ConnectionStrings__DeepSprout = $connection
}
$dbName = ([regex]::Match($connection, 'Database=([^;]+)')).Groups[1].Value
$sql = New-Object System.Data.SqlClient.SqlConnection (($connection -replace 'Database=[^;]+', 'Database=master') -replace 'Encrypt=True', 'Encrypt=False')
try {
    $sql.Open()
    $command = $sql.CreateCommand()
    $command.CommandText = "SELECT DB_ID(@name)"
    [void]$command.Parameters.AddWithValue('@name', $dbName)
    if ($command.ExecuteScalar() -is [System.DBNull]) { Fail "Database $dbName does not exist on this SQL Server." }
    $command.CommandText = "SELECT COUNT(*) FROM [$dbName].dbo.__EFMigrationsHistory WHERE MigrationId = '20261221072248_V5Lean4PushSubscription'"
    $command.Parameters.Clear()
    $pushReady = [int]$command.ExecuteScalar() -gt 0
} catch [System.Data.SqlClient.SqlException] {
    Fail "SQL Server could not be reached ($($_.Exception.Message)). Start the 'SQL Server (MSSQLSERVER)' service."
} finally { $sql.Dispose() }
Ok "database $dbName is reachable"
if (-not $pushReady) {
    Warn "Database $dbName does not have the approved ops.PushSubscription table yet (migration V5Lean4PushSubscription)."
    Say  '     Push notifications stay off until it is applied. The script never migrates a database. When you are ready:'
    Say  "       1. Back up:  sqlcmd -S . -E -C -Q ""BACKUP DATABASE [$dbName] TO DISK = N'$dbName-before-push.bak' WITH COPY_ONLY, INIT"""
    Say  "       2. Migrate:  `$env:DEEPSPROUT_V5_CONNECTION = '<the same connection string>'"
    Say  "                   dotnet ef database update --project src\DeepSprout.Infrastructure --startup-project src\DeepSprout.Infrastructure --context DeepSproutV5DbContext"
}

# ---- 2. Shared audio key -------------------------------------------------------------------------
$audioKey = [Environment]::GetEnvironmentVariable('AZM_AUDIO_KEY', 'User')
if (-not $audioKey) {
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $audioKey = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    [Environment]::SetEnvironmentVariable('AZM_AUDIO_KEY', $audioKey, 'User')
    Ok 'created the shared audio key (user environment variable AZM_AUDIO_KEY; not shown)'
} else { Ok 'shared audio key found' }
$env:AZM_AUDIO_KEY = $audioKey

# ---- 3. Web Push VAPID keys in User Secrets (outside the repository) ----------------------------
$secretsFile = Join-Path $env:APPDATA "Microsoft\UserSecrets\$secretsId\secrets.json"
$hasVapid = (Test-Path $secretsFile) -and ((Get-Content $secretsFile -Raw) -match '"Azm:PushPrivateKey"')
if (-not $hasVapid) {
    if (Get-Command node -ErrorAction SilentlyContinue) {
        # Node writes the two keys into secrets.json and keeps every other secret exactly as it is
        # (dotnet user-secrets set would turn numeric secrets such as Smtp:Port into strings).
        $script = @'
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const file = process.argv[1];
fs.mkdirSync(path.dirname(file), { recursive: true });
const secrets = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = privateKey.export({ format: 'jwk' });
const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
secrets['Azm:PushPublicKey'] = raw.toString('base64url');
secrets['Azm:PushPrivateKey'] = jwk.d;
fs.writeFileSync(file, JSON.stringify(secrets, null, 2));
'@
        & node -e $script $secretsFile
        if ($LASTEXITCODE -ne 0) { Warn 'VAPID keys could not be created; push notifications stay off.' }
        else { Ok 'created Web Push VAPID keys in User Secrets (not shown, not in the repository)' }
    } else { Warn 'Node.js is not installed, so VAPID keys were not created; push notifications stay off.' }
} else { Ok 'Web Push VAPID keys found in User Secrets' }

# ---- 4. Ollama -----------------------------------------------------------------------------------
if (-not $NoAi) {
    if ((Test-Url 'http://127.0.0.1:11434/api/tags') -ne 200) {
        $ollama = (Get-Command ollama -ErrorAction SilentlyContinue).Source
        if (-not $ollama) { $ollama = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe' }
        if (Test-Path $ollama) {
            Say 'starting Ollama...'
            $process = Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden -PassThru `
                -RedirectStandardOutput (Join-Path $logs 'ollama.out.log') -RedirectStandardError (Join-Path $logs 'ollama.err.log')
            $started += $process
            if (-not (Wait-Url 'http://127.0.0.1:11434/api/tags' @{} 25)) { Warn "Ollama did not start. See $logs\ollama.err.log. Azm will say it is offline." }
        } else { Warn 'Ollama is not installed. Azm will say it is offline; everything else works. Install it from ollama.com.' }
    }
    if ((Test-Url 'http://127.0.0.1:11434/api/tags') -eq 200) {
        $models = (Invoke-RestMethod 'http://127.0.0.1:11434/api/tags').models.name
        if ($models -contains $chatModel) { Ok "Ollama is running with $chatModel" }
        else { Warn "Ollama is running but $chatModel is missing. Run: ollama pull $chatModel   (and: ollama pull qwen3-embedding:0.6b)" }
    }
} else { Say 'Ollama skipped (-NoAi)' }

# ---- 5. Audio service ----------------------------------------------------------------------------
if (-not $NoAudio) {
    $audioHeaders = @{ 'X-Azm-Audio-Key' = $audioKey }
    $code = Test-Url 'http://127.0.0.1:8765/health' $audioHeaders
    if ($code -eq 403) {
        Warn 'An audio service is already running with a different key. Close its window (or end its python.exe) and run this script again.'
    } elseif ($code -eq 200) {
        Ok 'audio service already running'
    } elseif ($code -ne 0) {
        # Something answered on 8765 that is not the Azm audio service (for example a preview web server).
        $holder = Get-NetTCPConnection -State Listen -LocalPort 8765 -ErrorAction SilentlyContinue | Select-Object -First 1
        $name = if ($holder) { (Get-Process -Id $holder.OwningProcess -ErrorAction SilentlyContinue).ProcessName } else { 'unknown' }
        Warn ("Port 8765 (Azm voice) is used by another program: process {0} ({1}). Voice stays off until it is closed, for example: Stop-Process -Id {0}" -f $holder.OwningProcess, $name)
    } elseif (-not (Get-Command python -ErrorAction SilentlyContinue)) {
        Warn 'Python is not on PATH, so voice stays off. Install Python 3.12 with faster-whisper, piper-tts, av and numpy.'
    } else {
        Say 'starting the Azm audio service (loading speech models takes about 10 seconds)...'
        $env:AZM_WHISPER = $Whisper
        $process = Start-Process -FilePath (Get-Command python).Source -ArgumentList @('-I', '-W', 'ignore', (Join-Path $root 'tools\azm-audio\azm_audio.py')) `
            -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs 'audio.out.log') -RedirectStandardError (Join-Path $logs 'audio.err.log')
        $started += $process
        if (Wait-Url 'http://127.0.0.1:8765/health' $audioHeaders 60) { Ok "audio service ready (Whisper $Whisper, Piper)" }
        else {
            Warn "The audio service did not start, so voice stays off. Last lines of $logs\audio.err.log:"
            Get-Content (Join-Path $logs 'audio.err.log') -Tail 6 -ErrorAction SilentlyContinue | ForEach-Object { Say "     $_" }
        }
    }
} else { Say 'audio skipped (-NoAudio)' }

# ---- 6. Web app ----------------------------------------------------------------------------------
Write-Host ''
Write-Host "DeepSprout is starting on https://localhost:$Port  (Ctrl+C to stop)" -ForegroundColor Cyan
Write-Host ''
$env:ASPNETCORE_ENVIRONMENT = 'Development'
$exit = 0
try {
    & dotnet watch --project $web --no-hot-reload --launch-profile DeepSprout.Web -- --urls "https://localhost:$Port"
    $exit = $LASTEXITCODE
} finally {
    foreach ($process in $started) {
        if ($process -and -not $process.HasExited) { Stop-Process -Id $process.Id -ErrorAction SilentlyContinue }
    }
    if ($started.Count -gt 0) { Write-Host '  stopped the services this script started' }
}
if ($exit -ne 0) { Write-Host "  The web app stopped with exit code $exit. The messages above show why." -ForegroundColor Yellow }
exit $exit
