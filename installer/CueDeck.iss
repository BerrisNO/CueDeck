; CueDeck installer for Windows (Inno Setup 6).
; Built by build-installer.js, which passes:
;   /DAppVersion=1.0.0         the version shown to the user
;   /DStage=<folder>           the release zip, unpacked
;   /DIconFile=<file.ico>      the setup icon
; Do not compile this file by hand without those.
;
; What it does, per user (no administrator rights needed):
;   - puts the release files in %LOCALAPPDATA%\Programs\CueDeck
;   - copies CueDeck.xml + CueDeck.lua into grandMA3 onPC's plugin library, if grandMA3 onPC is installed
;   - offers to open app.cuedeck.streamDeckPlugin, so the Stream Deck app installs the plugin
;   - adds Start menu shortcuts to the folder, the install guide and the GitHub page

#ifndef AppVersion
  #error Run build-installer.js: AppVersion is not defined
#endif

#define MA3Library "{commonappdata}\MALightingTechnology\gma3_library\datapools\plugins"

[Setup]
AppId={{8DDA99F2-6E62-460A-B3AA-BA3AAC909A4F}
AppName=CueDeck
AppVersion={#AppVersion}
AppVerName=CueDeck {#AppVersion}
AppPublisher=Berris
AppPublisherURL=https://github.com/BerrisNO/CueDeck
AppSupportURL=https://github.com/BerrisNO/CueDeck/issues
AppUpdatesURL=https://github.com/BerrisNO/CueDeck/releases
DefaultDirName={autopf}\CueDeck
DefaultGroupName=CueDeck
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline
OutputBaseFilename=CueDeck-Setup-{#AppVersion}
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\CueDeck.ico
UninstallDisplayName=CueDeck {#AppVersion}
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
VersionInfoVersion={#AppVersion}
VersionInfoProductName=CueDeck
VersionInfoDescription=CueDeck setup: grandMA3 on your Stream Deck

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "ma3files"; Description: "Copy the grandMA3 plugin files to grandMA3 onPC's plugin library"; Check: HasMA3Library

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs
Source: "{#IconFile}"; DestDir: "{app}"; DestName: "CueDeck.ico"; Flags: ignoreversion
Source: "{#Stage}\grandMA3\CueDeck.xml"; DestDir: "{#MA3Library}"; Tasks: ma3files; Flags: ignoreversion
Source: "{#Stage}\grandMA3\CueDeck.lua"; DestDir: "{#MA3Library}"; Tasks: ma3files; Flags: ignoreversion

[Icons]
Name: "{group}\CueDeck folder"; Filename: "{app}"
Name: "{group}\CueDeck Install Guide"; Filename: "{app}\CueDeck Install Guide.pdf"
Name: "{group}\CueDeck on GitHub"; Filename: "https://github.com/BerrisNO/CueDeck"
Name: "{group}\Uninstall CueDeck"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\app.cuedeck.streamDeckPlugin"; Description: "Install the Stream Deck plugin now (the Stream Deck app asks you to confirm)"; Flags: shellexec postinstall skipifsilent; Check: HasStreamDeck
Filename: "{app}\CueDeck Install Guide.pdf"; Description: "Open the install guide"; Flags: shellexec postinstall skipifsilent unchecked
Filename: "{app}"; Description: "Open the CueDeck folder (starter profiles and the grandMA3 files)"; Flags: shellexec postinstall skipifsilent unchecked

[Messages]
FinishedLabel=CueDeck is installed.%n%nOne step is left, in grandMA3: open the Plugins pool, press Edit, tap an empty object, tap Import and choose CueDeck. Then tap the plugin to start it.%n%nThe install guide (in the Start menu) shows every step.

[Code]
function HasMA3Library: Boolean;
begin
  { grandMA3 onPC creates this folder when it is installed. }
  Result := DirExists(ExpandConstant('{commonappdata}\MALightingTechnology'));
end;

function HasStreamDeck: Boolean;
begin
  { The Stream Deck app registers the .streamDeckPlugin file type. }
  Result := RegKeyExists(HKEY_CLASSES_ROOT, '.streamDeckPlugin');
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpFinished) and not HasStreamDeck then
    WizardForm.FinishedLabel.Caption := WizardForm.FinishedLabel.Caption + #13#10#13#10 +
      'The Stream Deck app was not found. Install it from elgato.com, then double-click ' +
      'app.cuedeck.streamDeckPlugin in the CueDeck folder.';
  if (CurPageID = wpFinished) and not HasMA3Library then
    WizardForm.FinishedLabel.Caption := WizardForm.FinishedLabel.Caption + #13#10#13#10 +
      'grandMA3 onPC was not found on this computer. The two grandMA3 files are in the grandMA3 folder of the ' +
      'CueDeck folder: copy them to the grandMA3 you use (for a console: a USB stick).';
  if CurPageID = wpFinished then
    WizardForm.AdjustLabelHeight(WizardForm.FinishedLabel);
end;
