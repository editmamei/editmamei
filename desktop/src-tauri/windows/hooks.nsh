; Editmamei Desktop installer hooks (tauri.conf.json: bundle.windows.nsis.installerHooks).

!macro NSIS_HOOK_PREUNINSTALL
  ; A real uninstall gives every AI app back the setup it had before Editmamei Desktop changed it, and turns the
  ; Claude Desktop extension back on if Desktop turned it off. The engine is still in place at this point.
  ;
  ; Only a real uninstall: an uninstall started from Windows runs from a copy in the temp folder, while the installer's
  ; "uninstall before installing" step (a manual upgrade or downgrade) runs it in place with _?=, so $EXEDIR is $INSTDIR.
  ; The updater passes /UPDATE. Both keep the AI apps on Desktop.
  ${If} $UpdateMode <> 1
  ${AndIf} $EXEDIR != $INSTDIR
  ${AndIf} ${FileExists} "$INSTDIR\editmamei-engine.exe"
    editmamei_restore:
      nsExec::Exec '"$INSTDIR\editmamei-engine.exe" restore --entry-command "$INSTDIR\editmamei-engine.exe"'
      Pop $0
      ; 3: Claude Desktop is open, so its part was left for later (it rewrites its files when it closes).
      ${If} $0 == 3
      ${AndIfNot} ${Silent}
        MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "Close Claude Desktop so Editmamei Desktop can give it back its earlier setup, then click Retry. Cancel leaves Claude Desktop as it is." IDRETRY editmamei_restore
      ${EndIf}
  ${EndIf}

  ; After the restore: one usage event saying the app was uninstalled (the app sends it only when Usage statistics are on,
  ; with a 3 second limit, and always exits 0), so nothing here can hold up or fail the uninstall. Same real-uninstall test.
  ${If} $UpdateMode <> 1
  ${AndIf} $EXEDIR != $INSTDIR
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    nsExec::Exec '"$INSTDIR\${MAINBINARYNAME}.exe" --report-uninstall'
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; An AI app pointed at Desktop (Claude Desktop, Claude Code, ...) keeps the engine running from this folder, and a running
  ; engine can't be replaced. Stop every program started from the install folder first; the AI app starts it again when
  ; it next needs it. Only processes whose own file is under $INSTDIR are touched. The installer is a 32-bit program, so
  ; this runs the 32-bit PowerShell, whose Get-Process can't see a 64-bit program's path; the CIM process list can.
  nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\'; Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
  Pop $0
  Sleep 1000

  ; The engine folder is replaced whole on every install, so files an older version shipped and this one does not are
  ; not left behind. It holds only the bundled engine; settings and modules live in the user's profile, not here.
  RMDir /r "$INSTDIR\engine"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; The uninstaller removes the files it installed; this also clears any an older version left in the engine folder.
  RMDir /r "$INSTDIR\engine"
!macroend
