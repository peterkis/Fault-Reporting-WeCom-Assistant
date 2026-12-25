; Keep update mode silent even in an elevated inner instance. Direct installs keep the wizard.
!macro customInit
  ${if} ${isUpdated}
    SetSilent silent
  ${endif}
!macroend

!ifndef BUILD_UNINSTALLER
; SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH. Deliver the shell notification
; before the new process creates its taskbar button, even when shortcuts are kept.
Function YixiaoxiuRefreshShellIcons
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
FunctionEnd

; electron-builder runs this after installing files and links, before StartApp.
!macro customInstall
  ${If} ${isUpdated}
  ${OrIf} $INSTDIR == $perUserInstallationFolder
  ${OrIf} $INSTDIR == $perMachineInstallationFolder
    ${If} ${UAC_IsInnerInstance}
      ; Refresh the initiating user's shell, even if another account elevated.
      !insertmacro UAC_AsUser_Call Function YixiaoxiuRefreshShellIcons 0
    ${Else}
      Call YixiaoxiuRefreshShellIcons
    ${EndIf}
  ${EndIf}
!macroend
!endif

; Never terminate a running workbench during a manual upgrade: unsent input and UNKNOWN commands may exist.
!macro customCheckAppRunning
  nsProcess::_FindProcess "医小修工作台.exe"
  Pop $0
  ${If} $0 == 0
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONEXCLAMATION "请先在工作台中核对未确认操作、保存输入，再从托盘菜单退出工作台后重新安装。"
    ${EndIf}
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend
