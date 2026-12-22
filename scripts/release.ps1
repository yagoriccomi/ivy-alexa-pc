param(
    [Parameter(Mandatory = $true)][string]$Versao,   # ex.: 2.0.0-beta.1
    [switch]$SemPublicar                             # para antes do gh release (teste)
)
# Release da Ivy no PC do dono: testes -> pacote -> Setup (Inno Setup) -> manifesto assinado -> release em RASCUNHO.
# Chave privada: %USERPROFILE%\.ivy-release\release-private.pem (ou env IVY_RELEASE_KEY). Gere antes com
# node scripts\release\gerar-chave-release.js
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RepoDir = Split-Path -Parent $PSScriptRoot
$AgentDir = Join-Path $RepoDir 'agent'
$LambdaDir = Join-Path $RepoDir 'lambda'
$OutDir = Join-Path $RepoDir 'installer\Output'
$ReleaseDir = Join-Path $OutDir "release-$Versao"
$SetupName = "Ivy-Setup-$Versao.exe"

function Write-Step([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Fail([string]$Text) { Write-Host ''; Write-Host "ERRO: $Text" -ForegroundColor Red; exit 1 }

function Invoke-Checked([string]$File, [string[]]$Arguments, [string]$WorkingDirectory = $RepoDir) {
    Push-Location $WorkingDirectory
    try {
        & $File @Arguments
        if ($LASTEXITCODE -ne 0) { Fail "'$File $($Arguments -join ' ')' terminou com erro ($LASTEXITCODE)." }
    } finally {
        Pop-Location
    }
}

function Find-Iscc {
    $candidates = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
    )
    foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { return $c } }
    $cmd = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    Fail 'Inno Setup nao encontrado. Instale com: winget install JRSoftware.InnoSetup'
}

if ($Versao -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { Fail 'Versao invalida. Exemplo: 2.0.0-beta.1' }
foreach ($tool in @('node', 'npm', 'npx', 'git')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Fail "$tool nao encontrado." }
}
if (-not $SemPublicar -and -not (Get-Command 'gh' -ErrorAction SilentlyContinue)) { Fail 'gh (GitHub CLI) nao encontrado.' }

$keyPath = if ($env:IVY_RELEASE_KEY) { $env:IVY_RELEASE_KEY } else { Join-Path $env:USERPROFILE '.ivy-release\release-private.pem' }
if (-not (Test-Path -LiteralPath $keyPath)) { Fail "Chave de release ausente ($keyPath). Rode: node scripts\release\gerar-chave-release.js" }

Write-Step 'Credencial comum do broker'
$brokerFile = Join-Path $AgentDir 'build\broker.json'
if (-not (Test-Path -LiteralPath $brokerFile)) { Fail "agent\build\broker.json ausente (modelo: broker.example.json)." }
# ponytail: confere so o nome do usuario MQTT; ACL restrita no HiveMQ e responsabilidade do dono.
if ((Get-Content -LiteralPath $brokerFile -Raw | ConvertFrom-Json).username -cne 'ivy-pc') {
    Fail "broker.json precisa usar o usuario comum 'ivy-pc' (vai dentro do Setup publico). Nunca a credencial pessoal."
}

Write-Step 'Conferindo arvore limpa'
$dirty = git -C $RepoDir status --porcelain
if ($dirty) { Fail "Ha mudancas nao commitadas:`n$dirty" }

Write-Step 'Testes (lambda e agente)'
if (-not (Test-Path -LiteralPath (Join-Path $LambdaDir 'node_modules'))) {
    Invoke-Checked 'npx' @('--yes', 'yarn@1.22.22', 'install', '--frozen-lockfile', '--ignore-engines') $LambdaDir
}
Invoke-Checked 'npm' @('test') $LambdaDir
Invoke-Checked 'npm' @('ci') $AgentDir
Invoke-Checked 'npm' @('test') $AgentDir

Write-Step 'Versao do agente'
$pkgPath = Join-Path $AgentDir 'package.json'
$pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
if ($pkg.version -ne $Versao) {
    Fail "agent/package.json esta em $($pkg.version). Rode 'npm version $Versao --no-git-tag-version' em agent/, commite e repita."
}

Write-Step 'Pacote do agente'
Invoke-Checked 'npm' @('run', 'build:pacote') $AgentDir

Write-Step 'Setup (Inno Setup)'
$iscc = Find-Iscc
Invoke-Checked $iscc @("/DAppVersion=$Versao", (Join-Path $RepoDir 'installer\ivy.iss')) $RepoDir
$setupPath = Join-Path $OutDir $SetupName
if (-not (Test-Path -LiteralPath $setupPath)) { Fail "Setup nao gerado em $setupPath." }

Write-Step 'Assinando o manifesto'
Invoke-Checked 'node' @((Join-Path $RepoDir 'scripts\release\assinar-manifesto.js'), $setupPath, $Versao, $ReleaseDir)

$notes = Join-Path $ReleaseDir 'notas.md'
$template = [IO.File]::ReadAllText((Join-Path $RepoDir 'scripts\release\notas-da-release.md'), [Text.Encoding]::UTF8)
[IO.File]::WriteAllText($notes, $template.Replace('{versao}', $Versao).Replace('{setup}', $SetupName), (New-Object Text.UTF8Encoding $false))

if ($SemPublicar) {
    Write-Host "`n-SemPublicar: parado antes do gh. Arquivos em $ReleaseDir e $setupPath" -ForegroundColor Yellow
} else {
    Write-Step 'Criando release em RASCUNHO'
    Invoke-Checked 'gh' @('release', 'create', "v$Versao", '--draft', '--prerelease', '--title', "Ivy $Versao", '--notes-file', $notes,
        $setupPath, (Join-Path $ReleaseDir 'manifest.json'), (Join-Path $ReleaseDir 'manifest.sig')) $RepoDir
    Write-Host 'Rascunho criado. Revise e publique no GitHub.' -ForegroundColor Green
}

Write-Host ''
Write-Host 'LEMBRETE: envie o Setup como falso positivo a cada release:' -ForegroundColor Yellow
Write-Host '  https://www.microsoft.com/en-us/wdsi/filesubmission'
Write-Host '  https://opentip.kaspersky.com/'
