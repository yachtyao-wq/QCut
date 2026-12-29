// Native entry point. No URL data is passed to the recorder or a shell.
#import <Cocoa/Cocoa.h>

@interface Recorder : NSObject <NSApplicationDelegate>
@property(strong) NSStatusItem *item;
@property(strong) NSMenuItem *status, *startItem, *stopItem, *monitorItem;
@property(strong) NSTask *task;
@property BOOL stopping;
@end

@implementation Recorder
- (void)showRecording:(id)sender {
    [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:@"http://127.0.0.1:19372/monitor.html"]];
}
- (void)application:(NSApplication *)app openURLs:(NSArray<NSURL *> *)urls {
    // A cold launch is handled by applicationDidFinishLaunching.
    if (self.item) [self startService:nil];
}
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)flag {
    if (self.item) [self startService:nil];
    return YES;
}
- (void)updateState:(NSString *)state symbol:(NSString *)symbol detail:(NSString *)detail {
    NSStatusBarButton *button = self.item.button;
    button.image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil];
    button.imagePosition = NSImageLeft;
    button.title = [@" 轻剪 · " stringByAppendingString:state];
    button.toolTip = detail;
    self.status.title = detail;
    self.startItem.enabled = !self.task;
    self.stopItem.enabled = self.task && !self.stopping;
    self.monitorItem.enabled = self.stopItem.enabled && [state isEqualToString:@"运行中"];
}
- (void)failed:(NSString *)message {
    [self updateState:@"启动失败" symbol:@"exclamationmark.triangle.fill" detail:message];
}
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    NSMenu *menu = [NSMenu new];
    menu.autoenablesItems = NO;
    self.status = [menu addItemWithTitle:@"" action:nil keyEquivalent:@""];
    self.status.enabled = NO;
    [menu addItem:NSMenuItem.separatorItem];
    self.startItem = [menu addItemWithTitle:@"启动后台服务" action:@selector(startService:) keyEquivalent:@""];
    self.stopItem = [menu addItemWithTitle:@"停止后台服务…" action:@selector(stopService:) keyEquivalent:@""];
    self.monitorItem = [menu addItemWithTitle:@"查看录制状态与停止录制…" action:@selector(showRecording:) keyEquivalent:@""];
    [menu addItem:NSMenuItem.separatorItem];
    NSMenuItem *quit = [menu addItemWithTitle:@"退出轻剪后台程序" action:@selector(quit:) keyEquivalent:@"q"];
    for (NSMenuItem *item in @[self.startItem, self.stopItem, self.monitorItem, quit]) item.target = self;
    self.item.menu = menu;
    [self startService:nil];
}
- (BOOL)confirmStop {
    if (!self.task || self.stopping) return YES;
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"停止轻剪后台服务？";
    alert.informativeText = @"正在进行的拉流录制和本机字幕识别将中断。请先在网页结束录制并等待分段导入完成。";
    [alert addButtonWithTitle:@"取消"];
    [alert addButtonWithTitle:@"停止服务"];
    [NSApp activateIgnoringOtherApps:YES];
    return [alert runModal] == NSAlertSecondButtonReturn;
}
- (void)quit:(id)sender {
    if ([self confirmStop]) [NSApp terminate:nil];
}
- (void)stopService:(id)sender {
    if (![self confirmStop] || !self.task || self.stopping) return;
    self.stopping = YES;
    [self updateState:@"停止中" symbol:@"clock" detail:@"正在关闭录制与字幕服务…"];
    if (self.task.running) [self.task terminate];
}
- (void)startService:(id)sender {
    if (self.task) return;
    NSURL *base = NSBundle.mainBundle.resourceURL;
#ifdef __arm64__
    NSString *arch = @"aarch64";
#else
    NSString *arch = @"x86_64";
#endif
    NSURL *runtime = [base URLByAppendingPathComponent:[@"runtime/" stringByAppendingString:arch]];
    NSURL *service = [base URLByAppendingPathComponent:@"service"];
    NSTask *task = [NSTask new];
    task.executableURL = [runtime URLByAppendingPathComponent:@"bin/python3.14"];
    task.currentDirectoryURL = service;
    task.arguments = @[@"-Es", @"-B", @"-u", @"server.py", @"--runtime", @"--installed"];
    NSMutableDictionary *env = [NSProcessInfo.processInfo.environment mutableCopy];
    env[@"QJ_FFMPEG"] = [runtime URLByAppendingPathComponent:@"ffmpeg"].path;
    task.environment = env;
    self.task = task;
    [self updateState:@"启动中" symbol:@"clock" detail:@"正在启动录制与字幕服务…"];
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    __weak NSTask *starting = task;
    pipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *file) {
        NSData *data = file.availableData;
        file.readabilityHandler = nil;
        if (data.length) dispatch_async(dispatch_get_main_queue(), ^{
            if (self.task != starting || !self.task.running || self.stopping) return;
            [self updateState:@"运行中" symbol:@"play.circle.fill" detail:@"录制与字幕服务已启动 · 127.0.0.1:19372"];
        });
    };
    task.terminationHandler = ^(NSTask *finished) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.task != finished) return;
            self.task = nil;
            if (self.stopping) {
                self.stopping = NO;
                [self updateState:@"已停止" symbol:@"stop.circle" detail:@"录制与字幕服务已停止，可随时启动"];
            } else if (finished.terminationStatus == 3) {
                [self failed:@"端口 19372 被占用，请退出旧服务后重试"];
            } else {
                [self updateState:@"异常退出" symbol:@"exclamationmark.triangle.fill" detail:@"请重新启动服务，若仍失败请检查安装包"];
            }
        });
    };
    NSError *error = nil;
    if (![task launchAndReturnError:&error]) {
        pipe.fileHandleForReading.readabilityHandler = nil;
        self.task = nil;
        [self failed:error.localizedDescription];
    }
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
