// Native entry point. No URL data is passed to the recorder or a shell.
#import <Cocoa/Cocoa.h>

@interface Recorder : NSObject <NSApplicationDelegate>
@property(strong) NSStatusItem *item;
@property(strong) NSTask *task;
@end

@implementation Recorder
- (void)showRecording:(id)sender {
    [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:@"http://127.0.0.1:19372/monitor.html"]];
}
- (void)application:(NSApplication *)app openURLs:(NSArray<NSURL *> *)urls {
    // On cold launch applicationDidFinishLaunching starts the same fixed service.
    // Repeated opens deliberately do nothing.
}
- (void)failed:(NSString *)message {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"央视频轻剪录制服务未能启动";
    alert.informativeText = message;
    [alert addButtonWithTitle:@"关闭"];
    [NSApp activateIgnoringOtherApps:YES];
    [alert runModal];
    [NSApp terminate:nil];
}
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    NSURL *base = NSBundle.mainBundle.resourceURL;
#ifdef __arm64__
    NSString *arch = @"aarch64";
#else
    NSString *arch = @"x86_64";
#endif
    NSURL *runtime = [base URLByAppendingPathComponent:[@"runtime/" stringByAppendingString:arch]];
    NSURL *service = [base URLByAppendingPathComponent:@"service"];
    self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    self.item.button.title = @"轻剪";
    self.item.button.toolTip = @"央视频轻剪 · 本机录制服务";
    NSMenu *menu = [NSMenu new];
    NSMenuItem *status = [menu addItemWithTitle:@"正在启动…" action:nil keyEquivalent:@""];
    NSMenuItem *recording = [menu addItemWithTitle:@"录制状态与停止…" action:@selector(showRecording:) keyEquivalent:@""];
    recording.target = self;
    [menu addItem:NSMenuItem.separatorItem];
    [menu addItemWithTitle:@"退出录制服务" action:@selector(terminate:) keyEquivalent:@"q"];
    self.item.menu = menu;
    NSTask *task = [NSTask new];
    task.executableURL = [runtime URLByAppendingPathComponent:@"bin/python3.14"];
    task.currentDirectoryURL = service;
    task.arguments = @[@"-Es", @"-B", @"-u", @"server.py", @"--runtime", @"--installed"];
    NSMutableDictionary *env = [NSProcessInfo.processInfo.environment mutableCopy];
    env[@"QJ_FFMPEG"] = [runtime URLByAppendingPathComponent:@"ffmpeg"].path;
    task.environment = env;
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    pipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *file) {
        NSData *data = file.availableData;
        file.readabilityHandler = nil;
        if (data.length) dispatch_async(dispatch_get_main_queue(), ^{
            status.title = @"录制服务已启动 · 请返回剪辑网页";
        });
    };
    task.terminationHandler = ^(NSTask *finished) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!self.task) return;
            self.task = nil;
            [self failed:finished.terminationStatus == 3
                ? @"本机端口 19372 已被占用。如果旧版服务正在运行，请先结束录制，退出旧服务再启动。"
                : @"无法加载录制组件。请检查系统安全提示及安装包完整性，重新安装后再试。"];
        });
    };
    NSError *error = nil;
    if (![task launchAndReturnError:&error]) {
        [self failed:error.localizedDescription];
        return;
    }
    self.task = task;
}
- (void)applicationWillTerminate:(NSNotification *)note {
    NSTask *task = self.task;
    self.task = nil;
    if (task.running) [task terminate];
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        Recorder * __attribute__((objc_precise_lifetime)) delegate = [Recorder new];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
