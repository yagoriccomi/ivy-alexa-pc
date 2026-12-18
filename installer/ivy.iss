; Setup da Ivy. Compilar: ISCC /DAppVersion=2.0.0-beta.1 installer\ivy.iss (o scripts\release.ps1 faz isso).
; Requer agent\dist\Ivy\app (npm run build:pacote).
#ifndef AppVersion
  #error Passe /DAppVersion=<versao>
#endif

[Setup]
AppId={{B7E4C1A2-5D3F-4E8A-9C61-2F0A7D94B3E5}
AppName=Ivy
AppVersion={#AppVersion}
AppPublisher=Yago Riccomi
DefaultDirName={localappdata}\Programs\Ivy
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=Output
OutputBaseFilename=Ivy-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
UninstallDisplayName=Ivy
CloseApplications=no
#ifexist "..\agent\src\desktop\icones\ivy.ico"
SetupIconFile=..\agent\src\desktop\icones\ivy.ico
#endif

[Languages]
Name: "brazilianportuguese"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Files]
Source: "..\agent\dist\Ivy\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Run]
; Primeira instalacao: o agente mostra o codigo de pareamento e pede elevacao so para as tarefas agendadas.
Filename: "{app}\node.exe"; Parameters: """{app}\ivy.cjs"" --instalar"; Check: not IsUpdate; Flags: waituntilterminated
; Atualizacao (/ATUALIZAR): silenciosa, sem perguntas.
Filename: "{app}\node.exe"; Parameters: """{app}\ivy.cjs"" --atualizar"; Check: IsUpdate; Flags: waituntilterminated runhidden

[UninstallRun]
Filename: "{app}\node.exe"; Parameters: """{app}\ivy.cjs"" --desinstalar"; RunOnceId: "IvyDesinstalar"; Flags: waituntilterminated runhidden

[Code]
// O updater passa /ATUALIZAR sem valor; {param:} so reconhece /NOME=valor.
function IsUpdate: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/ATUALIZAR') = 0 then
      Result := True;
end;

// Antes de copiar: para o agente em execucao (T3 implementa --parar) para nao travar node.exe/ivy.cjs.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\ivy.cjs')) and FileExists(ExpandConstant('{app}\node.exe')) then
    Exec(ExpandConstant('{app}\node.exe'), ExpandConstant('"{app}\ivy.cjs" --parar'), '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;
