param(
    [Parameter(Mandatory = $true)][string]$StatusFile,
    [Parameter(Mandatory = $true)][string]$LogFile,
    [Parameter(Mandatory = $true)][int]$ParentPid
)
# Icone da bandeja da Ivy.
# So LE o arquivo de status escrito pela sessao de desktop e ESCREVE comandos fixos no stdout
# (pause | resume | openlog | shutdown | quit | programs_refresh | programs_edit | routines | deploy | rename <nome>
#  | claude_toggle | pairing_code | pair_yes <id> | pair_no <id>).
# "Copiar log" le so o arquivo -LogFile (fixo, ja mascarado) e poe as ultimas linhas na area de transferencia.
# Nenhum texto externo e executado aqui; o nome digitado em "Trocar nome" e validado pelo agente.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName Microsoft.VisualBasic

# ---- Tokens de tema (barra de tarefas clara / escura) ----
$Palette = @{
    Light = @{ ready = '#1A7F37'; paused = '#9A6700'; offline = '#57606A'; core_down = '#CF222E'; outline = '#1F2328' }
    Dark  = @{ ready = '#3FB950'; paused = '#D29922'; offline = '#8B949E'; core_down = '#F85149'; outline = '#F0F6FC' }
}
$Labels = @{
    ready     = 'pronto'
    paused    = 'pausado (ações recusadas)'
    offline   = 'sem conexão, tentando de novo'
    core_down = 'núcleo parado'
}
$AppName = 'Ivy'
$PollIntervalMs = 1000
$OfflineNoticeAfterSeconds = 60
$BalloonTimeoutMs = 5000
$CopyLogLines = 200

$script:IconCache = @{}
$script:State = 'core_down'
$script:LastNoticeId = 0
$script:LastPromptId = 0
$script:Menu = @{ repo = $false; claudeEnabled = $false }
$script:OfflineSince = $null
$script:OfflineNoticeShown = $false

function Get-ThemeName {
    try {
        $value = Get-ItemPropertyValue -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name 'SystemUsesLightTheme'
        if ($value -eq 1) { return 'Light' }
    } catch { }
    return 'Dark'
}

# Ícone PC gamer: luzes acesas quando pronto; "apagadas" (cinza) sem conexão ou com o núcleo parado.
$IconFolder = Join-Path $PSScriptRoot 'icones'
$IconSize = 32
$PausedBadgeColor = '#F5A623'
$LightsOnStates = @('ready', 'paused')

function Get-ImageIcon([string]$State, [string]$Theme) {
    $fileName = if ($LightsOnStates -contains $State) { 'ligado.png' } elseif ($Theme -eq 'Light') { 'apagado-claro.png' } else { 'apagado-escuro.png' }
    $path = Join-Path $IconFolder $fileName
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $source = [System.Drawing.Image]::FromFile($path)
    $bitmap = New-Object System.Drawing.Bitmap $IconSize, $IconSize
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.DrawImage($source, 0, 0, $IconSize, $IconSize)
    if ($State -eq 'paused') {
        $badge = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($PausedBadgeColor))
        $graphics.FillEllipse($badge, $IconSize - 13, $IconSize - 13, 12, 12)
    }
    $graphics.Dispose()
    $source.Dispose()
    return [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
}

function Get-StateIcon([string]$State) {
    $theme = Get-ThemeName
    $key = "$theme-$State"
    if ($script:IconCache.ContainsKey($key)) { return $script:IconCache[$key] }
    $imageIcon = Get-ImageIcon $State $theme
    if ($null -ne $imageIcon) {
        $script:IconCache[$key] = $imageIcon
        return $imageIcon
    }
    # Sem as imagens (instalação antiga): bolinha colorida por estado.
    $colors = $Palette[$theme]
    $bitmap = New-Object System.Drawing.Bitmap 16, 16
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $fill = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($colors[$State]))
    $pen = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml($colors.outline)), 1
    $graphics.FillEllipse($fill, 1, 1, 13, 13)
    $graphics.DrawEllipse($pen, 1, 1, 13, 13)
    $graphics.Dispose()
    $icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())
    $script:IconCache[$key] = $icon
    return $icon
}

function Send-Command([string]$Name) {
    [Console]::Out.WriteLine($Name)
    [Console]::Out.Flush()
}

function Show-Notice([string]$Text) {
    $notifyIcon.ShowBalloonTip($BalloonTimeoutMs, $AppName, $Text, [System.Windows.Forms.ToolTipIcon]::Info)
}

$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$headerItem = $menu.Items.Add("${AppName}: iniciando")
$headerItem.Enabled = $false
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$pauseItem = $menu.Items.Add('Pausar ações')
$logItem = $menu.Items.Add('Abrir log')
$copyLogItem = $menu.Items.Add('Copiar log')
$pairingCodeItem = $menu.Items.Add('Mostrar código de pareamento')
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$programsMenu = New-Object System.Windows.Forms.ToolStripMenuItem 'Programas'
$refreshItem = $programsMenu.DropDownItems.Add('Atualizar lista de programas')
$editItem = $programsMenu.DropDownItems.Add('Editar lista de programas')
$routinesItem = $programsMenu.DropDownItems.Add('Gerar rotinas sugeridas do app Alexa')
[void]$menu.Items.Add($programsMenu)
$claudeMenu = New-Object System.Windows.Forms.ToolStripMenuItem 'Claude Code'
$claudeToggleItem = $claudeMenu.DropDownItems.Add('Ligar Claude Code')
$claudeAnswerItem = $claudeMenu.DropDownItems.Add('Abrir última resposta do Claude')
$claudeImportItem = $claudeMenu.DropDownItems.Add('Importar pastas do Claude Code')
$claudeFoldersEditItem = $claudeMenu.DropDownItems.Add('Editar lista de pastas')
$claudeFolderItem = $claudeMenu.DropDownItems.Add('Adicionar pasta (vira a padrão)…')
$claudePinItem = $claudeMenu.DropDownItems.Add('Definir PIN…')
$claudeLockItem = $claudeMenu.DropDownItems.Add('Encerrar sessão (pede o PIN de novo)')
[void]$menu.Items.Add($claudeMenu)
$renameItem = $menu.Items.Add('Trocar nome de chamada…')
$updateItem = $menu.Items.Add('Atualizar a Ivy…')
$deployItem = $menu.Items.Add('Publicar skill na Alexa…')
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$shutdownItem = $menu.Items.Add('Desligar o agente…')
$quitItem = $menu.Items.Add('Fechar ícone')

# Dono TopMost: sem ele, a confirmação nasce atrás das outras janelas.
$topOwner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }

$pauseItem.add_Click({
    if ($script:State -eq 'paused') { Send-Command 'resume' } else { Send-Command 'pause' }
})
$logItem.add_Click({ Send-Command 'openlog' })
$copyLogItem.add_Click({
    try {
        $lines = Get-Content -LiteralPath $LogFile -Tail $CopyLogLines -Encoding UTF8
        Set-Clipboard -Value ($lines -join "`r`n")
        Show-Notice "Últimas $CopyLogLines linhas do log copiadas. Cole na conversa com quem está ajudando."
    } catch {
        Show-Notice 'Ainda não há log para copiar.'
    }
})
$pairingCodeItem.add_Click({ Send-Command 'pairing_code' })
$claudeToggleItem.add_Click({ Send-Command 'claude_toggle' })
$refreshItem.add_Click({ Send-Command 'programs_refresh' })
$editItem.add_Click({ Send-Command 'programs_edit' })
$routinesItem.add_Click({ Send-Command 'routines' })
$renameItem.add_Click({
    $name = [Microsoft.VisualBasic.Interaction]::InputBox(
        "Como a Alexa deve chamar este PC? Com artigo, só letras.`nExemplos: a ivy, a morgana.`n`nO novo nome vale depois de 'Publicar skill na Alexa'.",
        $AppName, '')
    $clean = ($name -replace '[\r\n]', ' ').Trim()
    if ($clean) { Send-Command "rename $clean" }
})
$claudeAnswerItem.add_Click({ Send-Command 'claude_answer' })
$claudeLockItem.add_Click({ Send-Command 'claude_lock' })
$claudeImportItem.add_Click({ Send-Command 'claude_import' })
$claudeFoldersEditItem.add_Click({ Send-Command 'claude_folders_edit' })
$claudeFolderItem.add_Click({
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = 'Pasta do projeto onde o Claude Code vai receber as ordens por voz'
    if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Send-Command "claude_folder $($dialog.SelectedPath)" }
})
$claudePinItem.add_Click({
    $pin = [Microsoft.VisualBasic.Interaction]::InputBox(
        "PIN de 4 a 8 dígitos para o Claude Code (pode começar com 0).`nEvite repetições e sequências como 1111 ou 1234.`nA Alexa vai pedir este PIN a cada 3 horas.",
        $AppName, '')
    $digits = ($pin -replace '[^0-9]', '')
    if ($digits) { Send-Command "claude_pin $digits" }
})
$deployItem.add_Click({
    $answer = [System.Windows.Forms.MessageBox]::Show($topOwner,
        'Publicar a skill na Amazon (nome de chamada e verbos)? Uma janela vai mostrar o andamento.',
        $AppName, [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)
    if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) { Send-Command 'deploy' }
})
$updateItem.add_Click({
    $answer = [System.Windows.Forms.MessageBox]::Show($topOwner,
        'Atualizar a Ivy com a versão do repositório? O instalador vai abrir (pede administrador); responda Sim para manter a configuração.',
        $AppName, [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)
    if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) { Send-Command 'update' }
})
$shutdownItem.add_Click({
    $answer = [System.Windows.Forms.MessageBox]::Show($topOwner,
        'Desligar o agente? A Alexa não conseguirá executar ações até o próximo reinício do Windows.',
        $AppName, [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
    if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) { Send-Command 'shutdown' }
})
$quitItem.add_Click({
    Send-Command 'quit'
    $notifyIcon.Visible = $false
    [System.Windows.Forms.Application]::Exit()
})

function Show-PairingPrompt($Prompt) {
    $id = [int]$Prompt.id
    $number = [string]$Prompt.number
    if ($number -notmatch '^\d{2}$') { return }
    $answer = [System.Windows.Forms.MessageBox]::Show($topOwner,
        "Parear com esta Alexa?`n`nNúmero $number`n`nConfira se a Alexa falou o mesmo número.",
        $AppName, [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)
    if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) { Send-Command "pair_yes $id" } else { Send-Command "pair_no $id" }
}

function Update-View {
    $label = $Labels[$script:State]
    $notifyIcon.Icon = Get-StateIcon $script:State
    $notifyIcon.Text = "${AppName}: $label"
    $headerItem.Text = "${AppName}: $label"
    $pauseItem.Text = $(if ($script:State -eq 'paused') { 'Retomar ações' } else { 'Pausar ações' })
    $pauseItem.Enabled = $script:State -ne 'core_down'
    $updateItem.Visible = [bool]$script:Menu.repo
    $deployItem.Visible = [bool]$script:Menu.repo
    $claudeToggleItem.Text = $(if ($script:Menu.claudeEnabled) { 'Desligar Claude Code' } else { 'Ligar Claude Code' })
}

function Read-Status {
    try {
        $status = Get-Content -LiteralPath $StatusFile -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        return
    }
    if ($Labels.ContainsKey([string]$status.state)) { $script:State = [string]$status.state }
    if ($null -ne $status.notice -and [int]$status.notice.id -gt $script:LastNoticeId) {
        $script:LastNoticeId = [int]$status.notice.id
        Show-Notice ([string]$status.notice.text)
    }
    if ($null -ne $status.menu) { $script:Menu = @{ repo = [bool]$status.menu.repo; claudeEnabled = [bool]$status.menu.claudeEnabled } }
    if ($null -ne $status.prompt -and [int]$status.prompt.id -gt $script:LastPromptId) {
        $script:LastPromptId = [int]$status.prompt.id
        Show-PairingPrompt $status.prompt
    }
}

function Test-OfflineTooLong {
    if ($script:State -ne 'offline') {
        $script:OfflineSince = $null
        $script:OfflineNoticeShown = $false
        return
    }
    if ($null -eq $script:OfflineSince) { $script:OfflineSince = Get-Date }
    $elapsed = ((Get-Date) - $script:OfflineSince).TotalSeconds
    if (-not $script:OfflineNoticeShown -and $elapsed -ge $OfflineNoticeAfterSeconds) {
        $script:OfflineNoticeShown = $true
        Show-Notice 'Sem conexão com o servidor de mensagens há mais de 1 minuto. Verifique a internet.'
    }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $PollIntervalMs
$timer.add_Tick({
    if ($null -eq (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
        $notifyIcon.Visible = $false
        [System.Windows.Forms.Application]::Exit()
        return
    }
    Read-Status
    Test-OfflineTooLong
    Update-View
})

$notifyIcon.ContextMenuStrip = $menu
Read-Status
Update-View
$notifyIcon.Visible = $true
$timer.Start()
[System.Windows.Forms.Application]::Run()
$timer.Stop()
$notifyIcon.Dispose()
