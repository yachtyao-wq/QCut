// Windows notification area controller. The installed server owns the HTTP
// listener. Only the controller owns the write end of its private stdin pipe.
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <tlhelp32.h>
#include <strsafe.h>
#include <winhttp.h>

#define TRAY (WM_APP+1)
#define WAKE (WM_APP+2)
#define UPGRADE (WM_APP+3)
#define CLASS L"QCut.Recorder.Tray"
#define TITLE L"轻剪 · 录制与字幕服务"
enum State { STOPPED, STARTING, RUNNING, STOPPING, FAILED };
enum Action { START=1, STOP, MONITOR, QUIT };
static const WCHAR *labels[] = {L"已停止",L"启动中",L"运行中",L"停止中",L"启动失败或异常退出"};
static enum State state;
static BOOL quitting;
static NOTIFYICONDATAW icon;
static HICON icons[5];
static UINT taskbarCreated;
static HANDLE service, control, output;
static WCHAR root[MAX_PATH], python[MAX_PATH], launcher[MAX_PATH];

static void closeHandle(HANDLE *h) {
    if (*h && *h != INVALID_HANDLE_VALUE) CloseHandle(*h);
    *h = NULL;
}
static void showState(enum State value) {
    BOOL notify = value==FAILED && state!=FAILED;
    state = value;
    icon.hIcon = icons[value];
    StringCchPrintfW(icon.szTip, ARRAYSIZE(icon.szTip), TITLE L" · %ls", labels[value]);
    if (!Shell_NotifyIconW(NIM_MODIFY, &icon)) Shell_NotifyIconW(NIM_ADD, &icon);
    if (notify) {
        NOTIFYICONDATAW notice = icon;
        notice.uFlags = NIF_INFO;
        notice.dwInfoFlags = NIIF_WARNING;
        StringCchCopyW(notice.szInfoTitle,ARRAYSIZE(notice.szInfoTitle),L"轻剪后台服务未运行");
        StringCchCopyW(notice.szInfo,ARRAYSIZE(notice.szInfo),L"请检查旧服务是否已退出，再点击托盘图标选择「启动后台服务」。");
        Shell_NotifyIconW(NIM_MODIFY,&notice);
    }
}
static void start(void) {
    if (service || quitting) return;
    WCHAR cmd[3*MAX_PATH];
    StringCchPrintfW(cmd, ARRAYSIZE(cmd), L"\"%ls\" -B -u -X utf8 \"%ls\\service\\server.py\" --runtime --installed --tray", python, root);
    SECURITY_ATTRIBUTES sa = {sizeof(sa),NULL,TRUE};
    STARTUPINFOW si = {.cb=sizeof(si), .dwFlags=STARTF_USESTDHANDLES};
    PROCESS_INFORMATION pi = {0};
    if (!CreatePipe(&si.hStdInput,&control,&sa,0) ||
        !SetHandleInformation(control,HANDLE_FLAG_INHERIT,0) ||
        !CreatePipe(&output,&si.hStdOutput,&sa,0) ||
        !SetHandleInformation(output,HANDLE_FLAG_INHERIT,0)) goto done;
    si.hStdError = CreateFileW(L"NUL",GENERIC_WRITE,FILE_SHARE_READ|FILE_SHARE_WRITE,&sa,OPEN_EXISTING,0,NULL);
    if (si.hStdError != INVALID_HANDLE_VALUE &&
        CreateProcessW(python,cmd,NULL,NULL,TRUE,CREATE_NO_WINDOW,NULL,root,&si,&pi)) {
        CloseHandle(pi.hThread);
        service = pi.hProcess;
    }
done:
    closeHandle(&si.hStdInput);
    closeHandle(&si.hStdOutput);
    closeHandle(&si.hStdError);
    if (!service) {closeHandle(&control); closeHandle(&output);}
    showState(service ? STARTING : FAILED);
}
static void stop(BOOL quit, BOOL prompt) {
    if (service && state != STOPPING && prompt &&
        MessageBoxW(icon.hWnd,L"停止后台服务将中断录制和本机字幕识别。请先结束录制并等待分段导入完成。确定停止吗？",
                    TITLE,MB_YESNO|MB_DEFBUTTON2|MB_ICONWARNING) != IDYES) return;
    if (quit) quitting = TRUE;
    if (service) {
        closeHandle(&control);
        showState(STOPPING);
    } else if (quitting) DestroyWindow(icon.hWnd);
}
static void tick(void) {
    if (!service) return;
    if (WaitForSingleObject(service,0)==WAIT_OBJECT_0) {
        closeHandle(&service); closeHandle(&output); closeHandle(&control);
        showState(state==STOPPING ? STOPPED : FAILED);
        if (quitting) DestroyWindow(icon.hWnd);
    } else if (state==STARTING) {
        DWORD ready = 0;
        if (PeekNamedPipe(output,NULL,0,NULL,&ready,NULL) && ready) showState(RUNNING);
    }
}
static void menu(HWND w) {
    HMENU m=CreatePopupMenu();
    WCHAR status[128];
    StringCchPrintfW(status,ARRAYSIZE(status),TITLE L" · %ls",labels[state]);
    AppendMenuW(m,MF_GRAYED,0,status);
    AppendMenuW(m,MF_SEPARATOR,0,NULL);
    AppendMenuW(m,service ? MF_GRAYED : MF_ENABLED,START,L"启动后台服务");
    AppendMenuW(m,service && state!=STOPPING ? MF_ENABLED : MF_GRAYED,STOP,L"停止后台服务…");
    AppendMenuW(m,state==RUNNING ? MF_ENABLED : MF_GRAYED,MONITOR,L"查看录制状态与停止录制…");
    AppendMenuW(m,MF_SEPARATOR,0,NULL);
    AppendMenuW(m,MF_ENABLED,QUIT,L"退出轻剪后台程序");
    POINT pt;
    GetCursorPos(&pt);
    SetForegroundWindow(w);
    int action=TrackPopupMenu(m,TPM_RETURNCMD|TPM_RIGHTBUTTON,pt.x,pt.y,0,w,NULL);
    DestroyMenu(m);
    PostMessageW(w,WM_NULL,0,0);
    if (action==START) start();
    if (action==STOP || action==QUIT) stop(action==QUIT,TRUE);
    if (action==MONITOR && state==RUNNING)
        ShellExecuteW(w,L"open",L"http://127.0.0.1:19372/monitor.html",NULL,NULL,SW_SHOWNORMAL);
}
static LRESULT CALLBACK windowProc(HWND w,UINT msg,WPARAM a,LPARAM b) {
    if (taskbarCreated && msg==taskbarCreated) {showState(state);return 0;}
    switch(msg) {
    case TRAY: if (b==WM_RBUTTONUP || b==WM_LBUTTONUP) menu(w); return 0;
    case WAKE: start(); return 0;
    case UPGRADE: stop(TRUE,FALSE); return 0;
    case WM_TIMER: tick(); return 0;
    case WM_CLOSE: stop(TRUE,TRUE); return 0;
    case WM_DESTROY:
        Shell_NotifyIconW(NIM_DELETE,&icon);
        closeHandle(&control);
        PostQuitMessage(0); return 0;
    }
    return DefWindowProcW(w,msg,a,b);
}

// Match only this user's installed executables. Never kill Python by name.
static HANDLE findProcess(const WCHAR *path) {
    HANDLE list=CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0), found=NULL;
    if (list==INVALID_HANDLE_VALUE) ExitProcess(1);
    PROCESSENTRY32W e={.dwSize=sizeof(e)};
    for (BOOL ok=Process32FirstW(list,&e);ok;ok=Process32NextW(list,&e)) {
        if (_wcsicmp(e.szExeFile,wcsrchr(path,L'\\')+1)) continue;
        HANDLE h=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,e.th32ProcessID);
        if (!h) continue;
        WCHAR file[MAX_PATH];
        DWORD size=ARRAYSIZE(file);
        if (QueryFullProcessImageNameW(h,0,file,&size) && !_wcsicmp(path,file)) {found=h;break;}
        CloseHandle(h);
    }
    CloseHandle(list);
    return found;
}
// 2.2+ can have an active capture even between FFmpeg reconnections.
static BOOL idle(void) {
    WCHAR path[MAX_PATH];
    for (int i=0;i<2;i++) {
        StringCchPrintfW(path,MAX_PATH,L"%ls\\runtime\\%ls.exe",root,i?L"ffmpeg":L"whisper-cli");
        HANDLE h=findProcess(path);
        if (h) {CloseHandle(h);return FALSE;}
    }
    StringCchPrintfW(path,MAX_PATH,L"%ls\\service\\monitor.html",root);
    if (GetFileAttributesW(path)==INVALID_FILE_ATTRIBUTES) return TRUE;
    HINTERNET session=WinHttpOpen(L"QCut",WINHTTP_ACCESS_TYPE_NO_PROXY,NULL,NULL,0);
    if (!session) return FALSE;
    WinHttpSetTimeouts(session,1500,1500,1500,1500);
    HINTERNET conn=WinHttpConnect(session,L"127.0.0.1",19372,0);
    HINTERNET req=conn?WinHttpOpenRequest(conn,L"POST",L"/api/monitor",NULL,NULL,NULL,0):NULL;
    DWORD noRedirect=WINHTTP_DISABLE_REDIRECTS,bytes=0;
    char data[128]={0};
    BOOL ok=req && WinHttpSetOption(req,WINHTTP_OPTION_DISABLE_FEATURE,&noRedirect,sizeof(noRedirect)) &&
        WinHttpSendRequest(req,L"Origin: http://127.0.0.1:19372\r\nContent-Type: application/json\r\n",-1L,"{}",2,2,0) &&
        WinHttpReceiveResponse(req,NULL) && WinHttpReadData(req,data,sizeof(data)-1,&bytes) &&
        !strcmp(data,"{\"active\": false}");
    if (req) WinHttpCloseHandle(req);
    if (conn) WinHttpCloseHandle(conn);
    WinHttpCloseHandle(session);
    return ok;
}
static int upgrade(void) {
    HANDLE tray=findProcess(launcher), py=findProcess(python);
    if (py && !idle()) return 2;
    if (tray) {
        HWND w=FindWindowW(CLASS,NULL);
        DWORD pid=0;
        GetWindowThreadProcessId(w,&pid);
        if (!w || pid!=GetProcessId(tray) || !PostMessageW(w,UPGRADE,0,0) ||
            WaitForSingleObject(tray,12000)!=WAIT_OBJECT_0) return 1;
    } else if (py) {
        // Legacy console build. Only send Ctrl+C in its own private console.
        FreeConsole();
        if (!AttachConsole(GetProcessId(py))) return 1;
        DWORD pids[2];
        BOOL sent=GetConsoleProcessList(pids,2)==2 &&
            SetConsoleCtrlHandler(NULL,TRUE) && GenerateConsoleCtrlEvent(CTRL_C_EVENT,0);
        FreeConsole();
        if (!sent) return 1;
    }
    if (py && WaitForSingleObject(py,10000)!=WAIT_OBJECT_0) return 1;
    return (findProcess(launcher) || findProcess(python)) ? 1 : 0;
}
int WINAPI wWinMain(HINSTANCE instance,HINSTANCE prev,PWSTR args,int show) {
    WCHAR local[MAX_PATH];
    if (FAILED(SHGetFolderPathW(NULL,CSIDL_LOCAL_APPDATA,NULL,0,local)) ||
        FAILED(StringCchPrintfW(root,MAX_PATH,L"%ls\\Programs\\QCut Recorder",local)) ||
        FAILED(StringCchPrintfW(python,MAX_PATH,L"%ls\\runtime\\python.exe",root)) ||
        FAILED(StringCchPrintfW(launcher,MAX_PATH,L"%ls\\QCutRecorder.exe",root))) return 1;
    if (!wcscmp(args,L"--prepare-update")) return upgrade();
    HANDLE mutex=CreateMutexW(NULL,FALSE,L"Local\\QCut.Recorder.Tray");
    if (!mutex) return 1;
    if (GetLastError()==ERROR_ALREADY_EXISTS) {
        HWND other=FindWindowW(CLASS,NULL);
        if (other) PostMessageW(other,WAKE,0,0);
        return 0;
    }
    WNDCLASSW wc={.lpfnWndProc=windowProc,.hInstance=instance,.lpszClassName=CLASS};
    if (!RegisterClassW(&wc)) return 1;
    icon.cbSize=sizeof(icon);
    icon.hWnd=CreateWindowW(CLASS,TITLE,0,0,0,0,0,NULL,NULL,instance,NULL);
    if (!icon.hWnd) return 1;
    icon.uID=1;
    icon.uCallbackMessage=TRAY;
    icon.uFlags=NIF_ICON|NIF_MESSAGE|NIF_TIP;
    for (int i=0;i<5;i++) icons[i]=LoadIconW(instance,MAKEINTRESOURCEW(101+i));
    taskbarCreated=RegisterWindowMessageW(L"TaskbarCreated");
    SetTimer(icon.hWnd,1,350,NULL);
    start();
    MSG msg;
    while (GetMessageW(&msg,NULL,0,0)>0) { TranslateMessage(&msg); DispatchMessageW(&msg); }
    return 0;
}
