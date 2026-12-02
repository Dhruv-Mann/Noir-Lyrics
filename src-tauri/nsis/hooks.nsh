!macro NSIS_HOOK_POSTUNINSTALL
  ; Remove optional Start with Windows registry entry if enabled
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "NoirLyrics"
  ; Offer optional user data removal (defaults to IDNO in silent uninstall mode)
  MessageBox MB_YESNO|MB_ICONQUESTION "Remove Noir-Lyrics local database, cached lyrics, preferences, and logs from AppData?" /SD IDNO IDYES _noir_remove_appdata
    Goto _noir_keep_appdata
_noir_remove_appdata:
  RMDir /r "$LOCALAPPDATA\com.noirlyrics.app"
  RMDir /r "$APPDATA\com.noirlyrics.app"
_noir_keep_appdata:
!macroend
