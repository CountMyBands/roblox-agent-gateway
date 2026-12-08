; electron-builder's NSIS hooks (it picks up build/installer.nsh by itself).
;
; Uninstalling quits the app the way its tray Quit does, before the stock
; "close the running app" check: `--quit` reaches a running app (it finishes
; calls in progress, stops its Rojo servers and stops the doorway), and with no
; app running it still closes a doorway left on the public ports
; (app/shell.js closeLeftDoorway). The doorway runs on the machine's own
; node.exe, outside the install folder, so the stock check never stops it and
; it would keep the ports after the app is gone.
;
; An update (the old uninstaller run with --updated) is left to the stock check.

!include "getProcessInfo.nsh"
Var pid

; How long the uninstaller waits for the app (and the --quit it started) to
; finish and exit before the stock check closes it, with or without an app
; running. At least NETWORK_GATEWAY_DRAIN_MS plus
; APP_QUIT_FORCE_EXIT_MS (test/installer-nsh.test.mjs checks it).
!define RAG_QUIT_WAIT_SECONDS 100

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !ifdef BUILD_UNINSTALLER
    ${ifNot} ${isUpdated}
      DetailPrint "Quitting ${PRODUCT_NAME}"
      ; Exec, not ExecWait: the wait below is capped, so a --quit that never exits can't hang the uninstall.
      Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
      Sleep 1000
      StrCpy $R1 0
      ragQuitWait:
        !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
        ${if} $R0 == 0
        ${andIf} $R1 < ${RAG_QUIT_WAIT_SECONDS}
          Sleep 1000
          IntOp $R1 $R1 + 1
          Goto ragQuitWait
        ${endIf}
    ${endIf}
  !endif
  !insertmacro _CHECK_APP_RUNNING
!macroend
