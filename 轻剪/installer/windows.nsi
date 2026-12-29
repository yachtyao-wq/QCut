Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!define URI "Software\Classes\qcut-recorder"
!define OWNER "cn.qcut.recorder.launcher"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\QCutRecorder"
!define ARGS '-B -u -X utf8 "$INSTDIR\service\server.py" --runtime --installed'
!define CHECK '"$INSTDIR\runtime\python.exe" ${ARGS} --check-install'
!define LAUNCH '"$INSTDIR\QCutRecorder.exe"'
Name "央视频轻剪录制服务"
OutFile "qcut-windows-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\QCut Recorder"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "QCut Recorder"
VIAddVersionKey "FileDescription" "央视频轻剪录制服务安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "QCut · 第三方许可见 licenses"
!define MUI_ICON "QCut.ico"
!define MUI_UNICON "QCut.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装轻剪录制与离线字幕"
!define MUI_WELCOMEPAGE_TEXT "内含 Python、FFmpeg 和 Whisper Small 多语言模型。支持拉流录制和本机字幕识别，离线识别无需联网或密钥。$\r$\n$\r$\n升级时自动关闭空闲旧服务。请先停止录制，等待片段导入和字幕识别完成。工程和录制文件将保留。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "返回轻剪，在「字幕 → 自动识别」选择「本地离线识别」，或点击「开始录制」。点击任务栏通知区域的轻剪图标可查看状态、启动或停止服务。图标可能在隐藏区域中。"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "启动录制与离线字幕服务"
!define MUI_FINISHPAGE_RUN_FUNCTION Launch
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\QCut Recorder"
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "需要 Windows 10 或更高版本的 64 位系统。"
    Abort
  ${EndIf}
  ClearErrors
  ReadRegStr $0 HKCU "${URI}" "QCutOwner"
  ${If} $0 != "${OWNER}"
    ClearErrors
    ReadRegStr $1 HKCU "${URI}\shell\open\command" ""
    ${IfNot} ${Errors}
      MessageBox MB_ICONSTOP "启动协议已被其他应用注册，安装已停止。"
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Function Launch
  ClearErrors
  Exec '${LAUNCH}'
  ${If} ${Errors}
    MessageBox MB_ICONEXCLAMATION "安装已完成，但未能启动本机服务。请从开始菜单打开 QCut Recorder，再返回剪辑页重试。"
  ${EndIf}
FunctionEnd

Section
  SetShellVarContext current
  InitPluginsDir
  File "/oname=$PLUGINSDIR\QCutUpdate.exe" "payload\QCutRecorder.exe"
  DetailPrint "正在检查并关闭空闲的轻剪旧服务…"
  nsExec::ExecToStack /TIMEOUT=30000 '"$PLUGINSDIR\QCutUpdate.exe" --prepare-update'
  Pop $0
  Pop $1
  ${If} $0 == 2
    MessageBox MB_ICONSTOP "正在录制、识别字幕或无法确认服务状态。请等待任务完成后再安装。"
    Abort
  ${ElseIf} $0 != 0
    MessageBox MB_ICONSTOP "旧服务未能退出。请从托盘退出轻剪或关闭旧录制窗口，再重新安装。"
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR"
  File /r "payload\*.*"
  File "QCut.ico"
  nsExec::ExecToStack /TIMEOUT=15000 '${CHECK}'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "本机录制组件检查失败。请检查安全软件提示及安装文件是否完整。$\r$\n$1"
    Abort
  ${EndIf}
  ClearErrors
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\QCut Recorder.lnk" "$INSTDIR\QCutRecorder.exe" "" "$INSTDIR\QCut.ico"
  WriteINIStr "$SMPROGRAMS\QCut 录制状态.url" "InternetShortcut" "URL" "http://127.0.0.1:19372/monitor.html"
  WriteRegStr HKCU "${ARP}" "DisplayName" "央视频轻剪录制服务 (QCut Recorder)"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\QCut.ico"
  WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${ARP}" "NoModify" 1
  WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
  WriteRegStr HKCU "${URI}" "" "URL:QCut Recorder"
  WriteRegStr HKCU "${URI}" "QCutOwner" "${OWNER}"
  WriteRegStr HKCU "${URI}" "URL Protocol" ""
  WriteRegStr HKCU "${URI}\DefaultIcon" "" '"$INSTDIR\QCut.ico",0'
  WriteRegStr HKCU "${URI}\shell\open\command" "" '${LAUNCH}'
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "无法写入当前用户的应用注册信息，请检查权限后重试。"
    Abort
  ${EndIf}
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  ${If} $INSTDIR != "$LOCALAPPDATA\Programs\QCut Recorder"
    Abort
  ${EndIf}
  ClearErrors
  Delete "$INSTDIR\QCutRecorder.exe"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "请先从任务栏通知区域退出轻剪，再卸载。"
    Abort
  ${EndIf}
  ClearErrors
  Delete "$INSTDIR\runtime\python.exe"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "请先停止录制并关闭录制服务窗口，再卸载。"
    Abort
  ${EndIf}
  ReadRegStr $0 HKCU "${URI}" "QCutOwner"
  ReadRegStr $1 HKCU "${URI}\shell\open\command" ""
  ${If} $0 == "${OWNER}"
  ${AndIf} $1 == '${LAUNCH}'
    DeleteRegKey HKCU "${URI}"
  ${EndIf}
  DeleteRegKey HKCU "${ARP}"
  Delete "$SMPROGRAMS\QCut Recorder.lnk"
  Delete "$SMPROGRAMS\QCut 录制状态.url"
  !include "remove-files.nsh"
  Delete "$INSTDIR\QCut.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
