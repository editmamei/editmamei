; Editmamei Desktop installer hooks (tauri.conf.json: bundle.windows.nsis.installerHooks).
;
; Engine layout: the installer copies the engine to engine-new\ (tauri.windows.conf.json), then moves it to its own
; folder, engine\<version>\, and writes that folder's name to engine\current. An AI app pointed at Desktop (Claude
; Desktop, Claude Code, ...) can keep an engine running across an update, and Windows won't replace a running program,
; so an install never writes into a folder an engine may run from. The launcher starts the engine that engine\current
; names and removes the older folders once nothing runs them (src-tauri/src/locate.rs).

; Real uninstall only: one started from Windows runs from a copy in the temp folder, while the installer's
; "uninstall before installing" step (a manual upgrade or downgrade) runs it in place with _?=, so $EXEDIR is $INSTDIR.
; The updater passes /UPDATE.
!macro EDITMAMEI_IF_REAL_UNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIf} $EXEDIR != $INSTDIR
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; A real uninstall gives every AI app back the setup it had before Editmamei Desktop changed it, and turns the
  ; Claude Desktop extension back on if Desktop turned it off. The engine is still in place at this point.
  !insertmacro EDITMAMEI_IF_REAL_UNINSTALL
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
  ; with a 3 second limit, and always exits 0), so nothing here can hold up or fail the uninstall. It also gives Windows
  ; the photo folder back as an ordinary one.
  !insertmacro EDITMAMEI_IF_REAL_UNINSTALL
  ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    nsExec::Exec '"$INSTDIR\${MAINBINARYNAME}.exe" --report-uninstall'
    Pop $0
  ${EndIf}

  ; The AI apps no longer point here, so stop any engine still running from the install folder, letting the uninstall
  ; remove it. Only processes whose own file is under $INSTDIR are touched. The uninstaller is a 32-bit program, so this
  ; runs the 32-bit PowerShell, whose Get-Process can't see a 64-bit program's path; the CIM process list can.
  !insertmacro EDITMAMEI_IF_REAL_UNINSTALL
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\'; Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
    Pop $0
    Sleep 1000
  ${EndIf}
!macroend

; Moves $INSTDIR\<file> out of the way when it can't be deleted because it is running. Windows lets a running program
; be renamed, so the new copy can go in its place; the launcher removes <file>.old<n> once that program has exited.
!macro EDITMAMEI_MOVE_ASIDE FILE
  Delete "$INSTDIR\${FILE}"
  ${If} ${FileExists} "$INSTDIR\${FILE}"
    StrCpy $R1 1
    ${DoWhile} ${FileExists} "$INSTDIR\${FILE}.old$R1"
      IntOp $R1 $R1 + 1
    ${Loop}
    Rename "$INSTDIR\${FILE}" "$INSTDIR\${FILE}.old$R1"
  ${EndIf}
!macroend

; Moves engine-new\ to a new folder under engine\: engine\<version>, or engine\<prefix>.<n> when that is taken.
; Leaves the chosen name in $R0, or "" when it failed. With COPY=1 a move that keeps failing becomes a copy, and the
; engine-new\ left behind is moved aside by the next install.
!macro EDITMAMEI_MOVE_STAGED_ENGINE PREFIX COPY
  CreateDirectory "$INSTDIR\engine"
  StrCpy $R0 "${PREFIX}"
  StrCpy $R1 0
  ${DoWhile} ${FileExists} "$INSTDIR\engine\$R0\*.*"
    IntOp $R1 $R1 + 1
    StrCpy $R0 "${PREFIX}.$R1"
  ${Loop}
  ; A virus scanner may briefly hold a file that was just written; try a few times.
  StrCpy $R2 0
  ${Do}
    ClearErrors
    Rename "$INSTDIR\engine-new" "$INSTDIR\engine\$R0"
    ${IfNot} ${Errors}
      ${Break}
    ${EndIf}
    IntOp $R2 $R2 + 1
    ${If} $R2 >= 10
      ${If} ${COPY} == 1
        ClearErrors
        CreateDirectory "$INSTDIR\engine\$R0"
        CopyFiles /SILENT "$INSTDIR\engine-new\*.*" "$INSTDIR\engine\$R0"
        ${If} ${Errors}
          ; A part copy is no engine; nothing runs from it yet.
          RMDir /r "$INSTDIR\engine\$R0"
          StrCpy $R0 ""
        ${EndIf}
      ${Else}
        StrCpy $R0 ""
      ${EndIf}
      ${Break}
    ${EndIf}
    Sleep 500
  ${Loop}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; An engine-new\ left by an install that stopped part way may be running: move it under engine\ like any other
  ; engine folder, so the launcher removes it once nothing runs it. Never delete it here.
  ${If} ${FileExists} "$INSTDIR\engine-new\*.*"
    !insertmacro EDITMAMEI_MOVE_STAGED_ENGINE "orphan.0" 0
    ; Still there: an engine runs from it, and this install could not write its files over a running one.
    ${If} $R0 == ""
      ${IfNot} ${Silent}
        MessageBox MB_OK|MB_ICONSTOP "An AI app is running Editmamei's engine from an earlier install that did not finish. Close your AI apps (Claude Desktop, Cursor, ...) and run the installer again."
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !insertmacro EDITMAMEI_MOVE_ASIDE "editmamei-engine.exe"
  !insertmacro EDITMAMEI_MOVE_ASIDE "editmamei-render.exe"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro EDITMAMEI_MOVE_STAGED_ENGINE "${VERSION}" 1
  ${If} $R0 != ""
    ; Written beside the folder, then swapped in, so the launcher never reads a half-written name.
    ClearErrors
    FileOpen $R3 "$INSTDIR\engine\current.new" w
    ${IfNot} ${Errors}
      FileWrite $R3 "$R0"
      FileClose $R3
      Delete "$INSTDIR\engine\current"
      Rename "$INSTDIR\engine\current.new" "$INSTDIR\engine\current"
    ${EndIf}
  ${EndIf}
  ; If both the move and the copy failed, the engine stays in engine-new\, which the launcher tries last.
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; A real uninstall removes every engine folder; an "uninstall before installing" step leaves them for the launcher.
  !insertmacro EDITMAMEI_IF_REAL_UNINSTALL
    ; The photo folder's own entry in the programs that start with Windows (src-tauri/src/remote/folder).
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME} photos"
    RMDir /r "$INSTDIR\engine"
    RMDir /r "$INSTDIR\engine-new"
    ; Holds only the bundled mindset previews, including any an older version shipped.
    RMDir /r "$INSTDIR\teasers"
    Delete "$INSTDIR\editmamei-engine.exe.old*"
    Delete "$INSTDIR\editmamei-render.exe.old*"
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
