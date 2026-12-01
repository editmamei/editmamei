; Editmamei Desktop installer hooks (tauri.conf.json: bundle.windows.nsis.installerHooks).

!macro NSIS_HOOK_PREUNINSTALL
  ; A real uninstall gives every AI app back the setup it had before Editmamei Desktop changed it, and turns the
  ; Claude Desktop extension back on if Desktop turned it off. The engine is still in place at this point.
  ; An update runs with /UPDATE and leaves the AI apps on Desktop.
  ${If} $UpdateMode <> 1
  ${AndIf} ${FileExists} "$INSTDIR\editmamei-engine.exe"
    nsExec::Exec '"$INSTDIR\editmamei-engine.exe" restore --entry-command "$INSTDIR\editmamei-engine.exe"'
    Pop $0
  ${EndIf}
!macroend
