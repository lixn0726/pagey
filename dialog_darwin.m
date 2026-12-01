// Native open/save panels for GOffice.
// Called on the GUI thread via webview.Dispatch; NSApp is already running.
#import <Cocoa/Cocoa.h>
#import <CoreText/CoreText.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

extern void gofficeOnOpenFile(char *path);
extern void gofficeOnOpenURL(char *url);
extern void gofficeOnFullScreenChanged(int isFull);
extern void gofficeOnMenuAction(char *action);
void GOfficeSetAppIcon(void);
void GOfficeZoomWindow(void *nsWindow);
void GOfficeToggleFullScreen(void *nsWindow);
static void gofficeSyncWindowAppearance(NSWindow *win);

static BOOL gHasMenuActionHandler = NO;
static NSMenuItem *gEditUndoItem = nil;
static NSMenuItem *gEditRedoItem = nil;
static NSMenuItem *gEditCutItem = nil;
static NSMenuItem *gEditCopyItem = nil;
static NSMenuItem *gEditPasteItem = nil;
static NSMenuItem *gEditSelectAllItem = nil;

static NSModalResponse gofficeRunModalPanel(NSSavePanel *panel) {
    if (gEditUndoItem) gEditUndoItem.keyEquivalent = @"z";
    if (gEditRedoItem) {
        gEditRedoItem.keyEquivalent = @"z";
        gEditRedoItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    }
    if (gEditCutItem) gEditCutItem.keyEquivalent = @"x";
    if (gEditCopyItem) gEditCopyItem.keyEquivalent = @"c";
    if (gEditPasteItem) gEditPasteItem.keyEquivalent = @"v";
    if (gEditSelectAllItem) gEditSelectAllItem.keyEquivalent = @"a";
    NSModalResponse res = [panel runModal];
    if (gEditUndoItem) gEditUndoItem.keyEquivalent = @"";
    if (gEditRedoItem) {
        gEditRedoItem.keyEquivalent = @"";
        gEditRedoItem.keyEquivalentModifierMask = NSEventModifierFlagCommand;
    }
    if (gEditCutItem) gEditCutItem.keyEquivalent = @"";
    if (gEditCopyItem) gEditCopyItem.keyEquivalent = @"";
    if (gEditPasteItem) gEditPasteItem.keyEquivalent = @"";
    if (gEditSelectAllItem) gEditSelectAllItem.keyEquivalent = @"";
    return res;
}

static void gofficeActivate(void) {
    NSApplication *app = [NSApplication sharedApplication];
    [app setActivationPolicy:NSApplicationActivationPolicyRegular];
    [app activateIgnoringOtherApps:YES];
}

char *GOfficeOpenDialog(void) {
    @autoreleasepool {
        gofficeActivate();
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        panel.title = @"打开";
        panel.canChooseFiles = YES;
        panel.canChooseDirectories = NO;
        panel.allowsMultipleSelection = NO;
        NSMutableArray<UTType *> *types = [NSMutableArray array];
        for (NSString *ext in @[@"xlsx", @"docx", @"csv", @"md", @"markdown", @"yaml", @"yml", @"json", @"jsonl", @"ndjson", @"xml", @"sql", @"txt"]) {
            UTType *t = [UTType typeWithFilenameExtension:ext];
            if (t != nil && ![types containsObject:t]) {
                [types addObject:t];
            }
        }
        for (NSString *uti in @[@"net.daringfireball.markdown", @"public.yaml", @"public.json", @"public.xml", @"public.plain-text"]) {
            UTType *t = [UTType typeWithIdentifier:uti];
            if (t != nil && ![types containsObject:t]) {
                [types addObject:t];
            }
        }
        if ([types count] > 0) {
            panel.allowedContentTypes = types;
        }
        if (gofficeRunModalPanel(panel) == NSModalResponseOK) {
            const char *p = panel.URL.path.UTF8String;
            return p ? strdup(p) : NULL;
        }
        return NULL;
    }
}

char *GOfficeOpenFolderDialog(void) {
    @autoreleasepool {
        gofficeActivate();
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        panel.title = @"打开文件夹";
        panel.prompt = @"打开";
        panel.canChooseFiles = NO;
        panel.canChooseDirectories = YES;
        panel.allowsMultipleSelection = NO;
        if (gofficeRunModalPanel(panel) == NSModalResponseOK) {
            const char *p = panel.URL.path.UTF8String;
            return p ? strdup(p) : NULL;
        }
        return NULL;
    }
}

char *GOfficeSaveDialog(const char *defaultName) {
    @autoreleasepool {
        gofficeActivate();
        NSSavePanel *panel = [NSSavePanel savePanel];
        panel.title = @"另存为";
        if (defaultName != NULL && defaultName[0] != '\0') {
            panel.nameFieldStringValue = [NSString stringWithUTF8String:defaultName];
        }
        if (gofficeRunModalPanel(panel) == NSModalResponseOK) {
            const char *p = panel.URL.path.UTF8String;
            return p ? strdup(p) : NULL;
        }
        return NULL;
    }
}

static const NSUInteger kMaxImageBytes = 32u * 1024u * 1024u;

static NSData *gofficeDataToPNG(NSData *raw) {
    if (raw == nil || raw.length == 0) {
        return nil;
    }
    NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:raw];
    if (rep == nil) {
        NSImage *img = [[NSImage alloc] initWithData:raw];
        if (img != nil) {
            NSData *tiff = [img TIFFRepresentation];
            if (tiff != nil) {
                rep = [NSBitmapImageRep imageRepWithData:tiff];
            }
        }
    }
    if (rep == nil) {
        return nil;
    }
    return [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
}

static void *gofficeMallocCopy(NSData *data, size_t *outLen) {
    if (data == nil || data.length == 0 || data.length > kMaxImageBytes) {
        return NULL;
    }
    void *buf = malloc(data.length);
    if (buf == NULL) {
        return NULL;
    }
    memcpy(buf, data.bytes, data.length);
    if (outLen != NULL) {
        *outLen = data.length;
    }
    return buf;
}

char *GOfficeReadClipboardImagePaths(void) {
    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        NSArray<NSURL *> *urls = [pb readObjectsForClasses:@[[NSURL class]]
                                                   options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
        if ([urls count] == 0) {
            return NULL;
        }
        NSSet<NSString *> *supportedExts = [NSSet setWithObjects:
            @"png", @"jpg", @"jpeg", @"gif", @"webp", @"bmp", @"tif", @"tiff", @"heic", @"heif", nil];
        NSMutableArray<NSString *> *paths = [NSMutableArray arrayWithCapacity:[urls count]];
        for (NSURL *url in urls) {
            if (![url isFileURL]) {
                continue;
            }
            NSURL *resolved = [url URLByResolvingSymlinksInPath];
            NSNumber *isRegular = nil;
            NSNumber *isDir = nil;
            [resolved getResourceValue:&isRegular forKey:NSURLIsRegularFileKey error:nil];
            [resolved getResourceValue:&isDir forKey:NSURLIsDirectoryKey error:nil];
            if (![isRegular boolValue] || [isDir boolValue]) {
                continue;
            }
            NSString *ext = url.pathExtension.lowercaseString ?: @"";
            if (![supportedExts containsObject:ext]) {
                continue;
            }
            NSString *p = url.path;
            if (p != nil && p.length > 0) {
                [paths addObject:p];
            }
        }
        if ([paths count] > 0) {
            NSString *joined = [paths componentsJoinedByString:@"\n"];
            const char *utf8 = joined.UTF8String;
            return utf8 ? strdup(utf8) : NULL;
        }
        return NULL;
    }
}

void *GOfficeReadClipboardImage(char **outName, char **outExt, size_t *outLen) {
    if (outName != NULL) *outName = NULL;
    if (outExt != NULL) *outExt = NULL;
    if (outLen != NULL) *outLen = 0;

    @autoreleasepool {
        NSPasteboard *pb = [NSPasteboard generalPasteboard];

        // Step 1: Copied file URLs (e.g. Finder copy) are handled by GOfficeReadClipboardImagePaths;
        // non-image file copies must NOT fall through to Finder file-icon TIFF.
        NSArray<NSURL *> *urls = [pb readObjectsForClasses:@[[NSURL class]]
                                                   options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
        if ([urls count] > 0) {
            return NULL;
        }

        // Step 2: Guard against copied rich text from Word/Pages/Numbers (which also put TIFF previews on pasteboard).
        if ([pb stringForType:NSPasteboardTypeString].length > 0 && [pb dataForType:NSPasteboardTypeRTF] != nil) {
            return NULL;
        }

        // Step 3: Check raw pasteboard image types in priority order.
        NSArray<NSArray<NSString *> *> *candidates = @[
            @[NSPasteboardTypePNG, @"png"],
            @[@"public.jpeg", @"jpg"],
            @[@"com.compuserve.gif", @"gif"],
            @[@"org.webmproject.webp", @"webp"],
        ];
        for (NSArray<NSString *> *entry in candidates) {
            NSData *raw = [pb dataForType:entry[0]];
            void *buf = gofficeMallocCopy(raw, outLen);
            if (buf != NULL) {
                if (outName != NULL) *outName = strdup("image");
                if (outExt != NULL) *outExt = strdup(entry[1].UTF8String);
                return buf;
            }
        }

        NSData *tiff = [pb dataForType:NSPasteboardTypeTIFF];
        if (tiff != nil && tiff.length > 0 && tiff.length <= kMaxImageBytes) {
            NSData *png = gofficeDataToPNG(tiff);
            void *buf = gofficeMallocCopy(png, outLen);
            if (buf != NULL) {
                if (outName != NULL) *outName = strdup("image");
                if (outExt != NULL) *outExt = strdup("png");
                return buf;
            }
        }
        return NULL;
    }
}

static NSArray<UTType *> *gofficeImageContentTypes(void) {
    NSMutableArray<UTType *> *types = [NSMutableArray array];
    for (NSString *ext in @[@"png", @"jpg", @"jpeg", @"gif", @"webp", @"bmp", @"tif", @"tiff", @"heic", @"heif"]) {
        UTType *t = [UTType typeWithFilenameExtension:ext];
        if (t != nil && ![types containsObject:t]) {
            [types addObject:t];
        }
    }
    return types;
}

static NSOpenPanel *gofficeImageOpenPanel(NSString *title, BOOL allowsMultiple) {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.title = title;
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = NO;
    panel.allowsMultipleSelection = allowsMultiple;
    NSArray<UTType *> *types = gofficeImageContentTypes();
    if ([types count] > 0) {
        panel.allowedContentTypes = types;
    }
    return panel;
}

char *GOfficeOpenImageDialog(void) {
    @autoreleasepool {
        gofficeActivate();
        NSOpenPanel *panel = gofficeImageOpenPanel(@"插入图片", YES);
        if (gofficeRunModalPanel(panel) == NSModalResponseOK) {
            NSMutableArray<NSString *> *paths = [NSMutableArray arrayWithCapacity:[panel.URLs count]];
            for (NSURL *u in panel.URLs) {
                NSString *p = u.path;
                if (p != nil && p.length > 0) {
                    [paths addObject:p];
                }
            }
            if ([paths count] > 0) {
                NSString *joined = [paths componentsJoinedByString:@"\n"];
                const char *utf8 = joined.UTF8String;
                return utf8 ? strdup(utf8) : NULL;
            }
        }
        return NULL;
    }
}

char *GOfficeOpenSingleImageDialog(void) {
    @autoreleasepool {
        gofficeActivate();
        NSOpenPanel *panel = gofficeImageOpenPanel(@"选择背景图片", NO);
        if (gofficeRunModalPanel(panel) == NSModalResponseOK) {
            const char *p = panel.URL.path.UTF8String;
            return p ? strdup(p) : NULL;
        }
        return NULL;
    }
}

char *GOfficeListSystemFonts(void) {
    @autoreleasepool {
        CFArrayRef arr = CTFontManagerCopyAvailableFontFamilyNames();
        if (arr == NULL) {
            return NULL;
        }
        NSMutableSet<NSString *> *seen = [NSMutableSet set];
        NSMutableArray<NSString *> *names = [NSMutableArray array];
        for (id item in (NSArray *)arr) {
            if (![item isKindOfClass:[NSString class]]) {
                continue;
            }
            NSString *name = (NSString *)item;
            if (name.length == 0 || [name hasPrefix:@"."]) {
                continue;
            }
            if (![seen containsObject:name]) {
                [seen addObject:name];
                [names addObject:name];
            }
        }
        CFRelease(arr);
        NSFileManager *fm = [NSFileManager defaultManager];
        if (![seen containsObject:@"SF Mono"] &&
            ([fm fileExistsAtPath:@"/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-Regular.otf"] ||
             [fm fileExistsAtPath:@"/System/Library/Fonts/SFNSMono.ttf"])) {
            [seen addObject:@"SF Mono"];
            [names addObject:@"SF Mono"];
        }
        if (![seen containsObject:@"SF Pro"] &&
            [fm fileExistsAtPath:@"/System/Library/Fonts/SFNS.ttf"]) {
            [seen addObject:@"SF Pro"];
            [names addObject:@"SF Pro"];
        }
        if (![seen containsObject:@"SF Pro Rounded"] &&
            [fm fileExistsAtPath:@"/System/Library/Fonts/SFNSRounded.ttf"]) {
            [seen addObject:@"SF Pro Rounded"];
            [names addObject:@"SF Pro Rounded"];
        }
        if ([names count] == 0) {
            return NULL;
        }
        [names sortUsingSelector:@selector(localizedCaseInsensitiveCompare:)];
        NSString *joined = [names componentsJoinedByString:@"\n"];
        const char *utf8 = joined.UTF8String;
        return utf8 ? strdup(utf8) : NULL;
    }
}

void *GOfficeConvertImageFileToPNG(const char *path, size_t *outLen) {
    if (outLen != NULL) *outLen = 0;
    if (path == NULL || path[0] == '\0') {
        return NULL;
    }
    @autoreleasepool {
        NSString *nsPath = [NSString stringWithUTF8String:path];
        if (nsPath == nil) {
            return NULL;
        }
        NSData *raw = [NSData dataWithContentsOfFile:nsPath];
        if (raw == nil || raw.length == 0 || raw.length > kMaxImageBytes) {
            return NULL;
        }
        NSData *png = gofficeDataToPNG(raw);
        return gofficeMallocCopy(png, outLen);
    }
}

void GOfficeSetAppIcon(void) {
    if (![NSThread isMainThread]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            GOfficeSetAppIcon();
        });
        return;
    }
    static dispatch_once_t iconOnce;
    dispatch_once(&iconOnce, ^{
        @autoreleasepool {
            NSString *iconPath = [[NSBundle mainBundle] pathForResource:@"icon" ofType:@"icns"];
            if (iconPath == nil) {
                NSString *exe = [[NSBundle mainBundle] executablePath];
                if (exe != nil) {
                    NSString *macOSDir = [exe stringByDeletingLastPathComponent];
                    NSString *contentsDir = [macOSDir stringByDeletingLastPathComponent];
                    NSString *candidate = [[contentsDir stringByAppendingPathComponent:@"Resources"]
                        stringByAppendingPathComponent:@"icon.icns"];
                    if ([[NSFileManager defaultManager] fileExistsAtPath:candidate]) {
                        iconPath = candidate;
                    }
                }
            }
            if (iconPath == nil) return;
            NSImage *img = [[NSImage alloc] initWithContentsOfFile:iconPath];
            if (img != nil) {
                NSApplication *app = [NSApplication sharedApplication];
                [app setApplicationIconImage:img];
                NSDockTile *tile = app.dockTile;
                NSSize sz = tile.size;
                if (sz.width <= 0 || sz.height <= 0) {
                    sz = NSMakeSize(128.0, 128.0);
                }
                NSImageView *view = [[NSImageView alloc] initWithFrame:NSMakeRect(0.0, 0.0, sz.width, sz.height)];
                view.imageScaling = NSImageScaleProportionallyUpOrDown;
                view.imageAlignment = NSImageAlignCenter;
                view.image = img;
                tile.contentView = view;
                [tile display];
            }
        }
    });
}

static void gofficeStopRunLoop(void) {
    NSApplication *app = [NSApplication sharedApplication];
    [app stop:nil];
    NSEvent *ev = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                     location:NSZeroPoint
                                modifierFlags:0
                                    timestamp:0
                                 windowNumber:0
                                      context:nil
                                      subtype:0
                                        data1:0
                                        data2:0];
    [app postEvent:ev atStart:YES];
}

static NSWindow *gofficeTargetWindow(void) {
    NSApplication *app = [NSApplication sharedApplication];
    NSWindow *win = [app keyWindow];
    if (win != nil) return win;
    win = [app mainWindow];
    if (win != nil) return win;
    return [app windows].firstObject;
}

@interface GOfficeAppDelegate : NSObject <NSApplicationDelegate, NSMenuItemValidation>
@end

@implementation GOfficeAppDelegate
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    (void)sender;
    return NO;
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    (void)sender;
    if (gHasMenuActionHandler) {
        dispatch_async(dispatch_get_main_queue(), ^{
            gofficeOnMenuAction((char *)"quit");
        });
        return NSTerminateCancel;
    }
    return NSTerminateNow;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    (void)notification;
    NSApplication *app = [NSApplication sharedApplication];
    [app setActivationPolicy:NSApplicationActivationPolicyRegular];
    GOfficeSetAppIcon();
    [app activateIgnoringOtherApps:YES];
    for (NSWindow *win in app.windows) {
        [win makeKeyAndOrderFront:nil];
    }
}

- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    @autoreleasepool {
        for (NSURL *url in urls) {
            if ([url isFileURL]) {
                const char *p = url.path.UTF8String;
                if (p != NULL && p[0] != '\0') {
                    gofficeOnOpenFile((char *)p);
                }
                continue;
            }
            NSString *scheme = url.scheme.lowercaseString;
            if ([scheme isEqualToString:@"pagey"] ||
                [scheme isEqualToString:@"http"] ||
                [scheme isEqualToString:@"https"]) {
                const char *u = url.absoluteString.UTF8String;
                if (u != NULL && u[0] != '\0') {
                    gofficeOnOpenURL((char *)u);
                }
            }
        }
        [application setActivationPolicy:NSApplicationActivationPolicyRegular];
        [application activateIgnoringOtherApps:YES];
        for (NSWindow *win in application.windows) {
            if (win.isMiniaturized) {
                [win deminiaturize:nil];
            }
            [win makeKeyAndOrderFront:nil];
        }
    }
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    (void)flag;
    for (NSWindow *win in sender.windows) {
        if (win.isMiniaturized) {
            [win deminiaturize:nil];
        }
        [win makeKeyAndOrderFront:nil];
    }
    [sender activateIgnoringOtherApps:YES];
    return YES;
}

- (void)pageyMenuQuit:(id)sender {
    (void)sender;
    if (gHasMenuActionHandler) {
        gofficeOnMenuAction((char *)"quit");
    } else {
        gofficeStopRunLoop();
    }
}

- (void)pageyMenuMinimize:(id)sender {
    (void)sender;
    NSWindow *win = gofficeTargetWindow();
    if (win != nil && !win.isMiniaturized) {
        [win miniaturize:nil];
    }
}

- (void)pageyMenuZoom:(id)sender {
    (void)sender;
    NSWindow *win = gofficeTargetWindow();
    if (win != nil) {
        GOfficeZoomWindow((void *)win);
    }
}

- (void)pageyMenuToggleFullScreen:(id)sender {
    (void)sender;
    NSWindow *win = gofficeTargetWindow();
    if (win != nil) {
        GOfficeToggleFullScreen((void *)win);
    }
}

- (void)pageyMenuDispatch:(id)sender {
    if (!gHasMenuActionHandler || ![sender isKindOfClass:[NSMenuItem class]]) return;
    id rep = [(NSMenuItem *)sender representedObject];
    if (![rep isKindOfClass:[NSString class]]) return;
    NSString *act = (NSString *)rep;
    if (act.length > 0) {
        gofficeOnMenuAction((char *)act.UTF8String);
    }
}

- (void)pageyMenuEditDispatch:(id)sender {
    if (![sender isKindOfClass:[NSMenuItem class]]) return;
    id rep = [(NSMenuItem *)sender representedObject];
    if (![rep isKindOfClass:[NSString class]]) return;
    NSString *act = (NSString *)rep;
    NSWindow *kw = [NSApp keyWindow];
    if (kw != nil && ![kw isKindOfClass:NSClassFromString(@"PageyWindow")]) {
        SEL sel = nil;
        if ([act isEqualToString:@"undo"]) sel = NSSelectorFromString(@"undo:");
        else if ([act isEqualToString:@"redo"]) sel = NSSelectorFromString(@"redo:");
        else if ([act isEqualToString:@"cut"]) sel = @selector(cut:);
        else if ([act isEqualToString:@"copy"]) sel = @selector(copy:);
        else if ([act isEqualToString:@"paste"]) sel = @selector(paste:);
        else if ([act isEqualToString:@"select-all"]) sel = @selector(selectAll:);
        if (sel != nil) {
            [NSApp sendAction:sel to:nil from:sender];
        }
        return;
    }
    if (gHasMenuActionHandler && act.length > 0) {
        gofficeOnMenuAction((char *)act.UTF8String);
    }
}

- (BOOL)validateMenuItem:(NSMenuItem *)menuItem {
    SEL act = menuItem.action;
    NSWindow *win = gofficeTargetWindow();
    if (act == @selector(pageyMenuMinimize:)) {
        return win != nil && !win.isMiniaturized && ((win.styleMask & NSWindowStyleMaskFullScreen) == 0);
    }
    if (act == @selector(pageyMenuZoom:)) {
        return win != nil && ((win.styleMask & NSWindowStyleMaskFullScreen) == 0);
    }
    if (act == @selector(pageyMenuToggleFullScreen:)) {
        if (win != nil) {
            BOOL inFull = (win.styleMask & NSWindowStyleMaskFullScreen) != 0;
            menuItem.title = inFull ? @"退出全屏" : @"进入全屏";
        }
        return win != nil;
    }
    return YES;
}
@end

static NSMenuItem *gofficeAddMenuItem(NSMenu *menu,
                                      NSString *title,
                                      SEL action,
                                      id target,
                                      NSString *key,
                                      NSEventModifierFlags mask,
                                      NSString *repObj) {
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:title
                                                  action:action
                                           keyEquivalent:(key ?: @"")];
    if (target != nil) {
        item.target = target;
    }
    if (key != nil && key.length > 0 && mask != 0) {
        item.keyEquivalentModifierMask = mask;
    }
    if (repObj != nil) {
        item.representedObject = repObj;
    }
    [menu addItem:item];
    return [item autorelease];
}

static NSMenu *gofficeAddSubmenu(NSMenu *mainMenu, NSString *title) {
    NSMenuItem *topItem = [[[NSMenuItem alloc] initWithTitle:@"" action:nil keyEquivalent:@""] autorelease];
    NSMenu *sub = [[[NSMenu alloc] initWithTitle:title] autorelease];
    topItem.submenu = sub;
    [mainMenu addItem:topItem];
    return sub;
}

static void gofficeSetupMainMenu(GOfficeAppDelegate *delegate) {
    static BOOL gMenuConfigured = NO;
    if (gMenuConfigured) return;
    gMenuConfigured = YES;

    NSApplication *app = [NSApplication sharedApplication];
    NSMenu *mainMenu = [[[NSMenu alloc] initWithTitle:@""] autorelease];

    // App menu (Pagey)
    NSMenu *appMenu = gofficeAddSubmenu(mainMenu, @"Pagey");
    gofficeAddMenuItem(appMenu, @"关于 Pagey", @selector(orderFrontStandardAboutPanel:), app, @"", 0, nil);
    [appMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(appMenu, @"隐藏 Pagey", @selector(hide:), app, @"h", NSEventModifierFlagCommand, nil);
    gofficeAddMenuItem(appMenu, @"隐藏其他", @selector(hideOtherApplications:), app, @"h", NSEventModifierFlagCommand | NSEventModifierFlagOption, nil);
    gofficeAddMenuItem(appMenu, @"全部显示", @selector(unhideAllApplications:), app, @"", 0, nil);
    [appMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(appMenu, @"退出 Pagey", @selector(pageyMenuQuit:), delegate, @"q", NSEventModifierFlagCommand, nil);

    // File menu
    NSMenu *fileMenu = gofficeAddSubmenu(mainMenu, @"文件");
    gofficeAddMenuItem(fileMenu, @"新建...", @selector(pageyMenuDispatch:), delegate, @"n", NSEventModifierFlagCommand, @"new");
    gofficeAddMenuItem(fileMenu, @"新建文档", @selector(pageyMenuDispatch:), delegate, @"n", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"new-docx");
    gofficeAddMenuItem(fileMenu, @"新建 Markdown", @selector(pageyMenuDispatch:), delegate, @"n", NSEventModifierFlagCommand | NSEventModifierFlagOption, @"new-md");
    gofficeAddMenuItem(fileMenu, @"新建标签页", @selector(pageyMenuDispatch:), delegate, @"t", NSEventModifierFlagCommand, @"new-tab");
    [fileMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(fileMenu, @"打开...", @selector(pageyMenuDispatch:), delegate, @"o", NSEventModifierFlagCommand, @"open");
    gofficeAddMenuItem(fileMenu, @"打开文件夹...", @selector(pageyMenuDispatch:), delegate, @"o", NSEventModifierFlagCommand | NSEventModifierFlagOption, @"open-folder");
    gofficeAddMenuItem(fileMenu, @"打开网页...", @selector(pageyMenuDispatch:), delegate, @"l", NSEventModifierFlagCommand, @"open-web-url");
    gofficeAddMenuItem(fileMenu, @"网页浏览历史", @selector(pageyMenuDispatch:), delegate, @"h", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"web-history");
    gofficeAddMenuItem(fileMenu, @"历史打开文件", @selector(pageyMenuDispatch:), delegate, @"o", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"recent");
    [fileMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(fileMenu, @"保存", @selector(pageyMenuDispatch:), delegate, @"s", NSEventModifierFlagCommand, @"save");
    gofficeAddMenuItem(fileMenu, @"另存为...", @selector(pageyMenuDispatch:), delegate, @"s", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"save-as");
    gofficeAddMenuItem(fileMenu, @"打开文件所在位置", @selector(pageyMenuDispatch:), delegate, @"r", NSEventModifierFlagCommand | NSEventModifierFlagOption, @"reveal");
    [fileMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(fileMenu, @"关闭标签页", @selector(pageyMenuDispatch:), delegate, @"w", NSEventModifierFlagCommand, @"close-tab");
    gofficeAddMenuItem(fileMenu, @"关闭窗口", @selector(pageyMenuDispatch:), delegate, @"w", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"close-window");

    // Edit menu (keep keyEquivalent empty while PageyWindow is active so WKWebView/clipboardKey handles custom copy/paste)
    NSMenu *editMenu = gofficeAddSubmenu(mainMenu, @"编辑");
    gEditUndoItem = gofficeAddMenuItem(editMenu, @"撤销", @selector(pageyMenuEditDispatch:), delegate, @"", 0, @"undo");
    gEditRedoItem = gofficeAddMenuItem(editMenu, @"重做", @selector(pageyMenuEditDispatch:), delegate, @"", 0, @"redo");
    [editMenu addItem:[NSMenuItem separatorItem]];
    gEditCutItem = gofficeAddMenuItem(editMenu, @"剪切", @selector(pageyMenuEditDispatch:), delegate, @"", 0, @"cut");
    gEditCopyItem = gofficeAddMenuItem(editMenu, @"复制", @selector(pageyMenuEditDispatch:), delegate, @"", 0, @"copy");
    gEditPasteItem = gofficeAddMenuItem(editMenu, @"粘贴", @selector(pageyMenuEditDispatch:), delegate, @"", 0, @"paste");
    gEditSelectAllItem = gofficeAddMenuItem(editMenu, @"全选", @selector(pageyMenuEditDispatch:), delegate, @"", 0, @"select-all");
    [editMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(editMenu, @"摘抄选中内容", @selector(pageyMenuDispatch:), delegate, @"e", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"excerpt");
    [editMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(editMenu, @"查找", @selector(pageyMenuDispatch:), delegate, @"f", NSEventModifierFlagCommand, @"find");
    gofficeAddMenuItem(editMenu, @"查找与替换", @selector(pageyMenuDispatch:), delegate, @"f", NSEventModifierFlagCommand | NSEventModifierFlagOption, @"replace");

    // View menu
    NSMenu *viewMenu = gofficeAddSubmenu(mainMenu, @"视图");
    gofficeAddMenuItem(viewMenu, @"放大", @selector(pageyMenuDispatch:), delegate, @"=", NSEventModifierFlagCommand, @"zoom-in");
    gofficeAddMenuItem(viewMenu, @"缩小", @selector(pageyMenuDispatch:), delegate, @"-", NSEventModifierFlagCommand, @"zoom-out");
    gofficeAddMenuItem(viewMenu, @"实际大小", @selector(pageyMenuDispatch:), delegate, @"0", NSEventModifierFlagCommand, @"zoom-reset");
    [viewMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(viewMenu, @"切换文件侧边栏", @selector(pageyMenuDispatch:), delegate, @"\\", NSEventModifierFlagCommand, @"toggle-folder-sidebar");
    gofficeAddMenuItem(viewMenu, @"切换网页侧边栏", @selector(pageyMenuDispatch:), delegate, @"l", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"toggle-web-sidebar");
    [viewMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(viewMenu, @"进入全屏", @selector(pageyMenuToggleFullScreen:), delegate, @"f", NSEventModifierFlagCommand | NSEventModifierFlagControl, nil);

    // Window menu
    NSMenu *windowMenu = gofficeAddSubmenu(mainMenu, @"窗口");
    gofficeAddMenuItem(windowMenu, @"最小化", @selector(pageyMenuMinimize:), delegate, @"m", NSEventModifierFlagCommand, nil);
    gofficeAddMenuItem(windowMenu, @"缩放", @selector(pageyMenuZoom:), delegate, @"", 0, nil);
    [windowMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(windowMenu, @"上一个标签页", @selector(pageyMenuDispatch:), delegate, @"[", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"prev-tab");
    gofficeAddMenuItem(windowMenu, @"下一个标签页", @selector(pageyMenuDispatch:), delegate, @"]", NSEventModifierFlagCommand | NSEventModifierFlagShift, @"next-tab");
    [windowMenu addItem:[NSMenuItem separatorItem]];
    gofficeAddMenuItem(windowMenu, @"前置全部窗口", @selector(arrangeInFront:), app, @"", 0, nil);
    [app setWindowsMenu:windowMenu];

    // Help menu
    NSMenu *helpMenu = gofficeAddSubmenu(mainMenu, @"帮助");
    gofficeAddMenuItem(helpMenu, @"键盘快捷键", @selector(pageyMenuDispatch:), delegate, @"/", NSEventModifierFlagCommand, @"shortcuts");

    [app setMainMenu:mainMenu];
}

void GOfficeSetMenuActionHandlerEnabled(int enabled) {
    gHasMenuActionHandler = (enabled != 0);
}

void GOfficeInitAppDelegate(void) {
    @autoreleasepool {
        static GOfficeAppDelegate *gAppDelegate = nil;
        NSApplication *app = [NSApplication sharedApplication];
        if (gAppDelegate == nil) {
            gAppDelegate = [[GOfficeAppDelegate alloc] init];
        }
        [app setDelegate:gAppDelegate];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        gofficeSetupMainMenu(gAppDelegate);
        GOfficeSetAppIcon();
    }
}

static NSEvent *gLastLeftMouseDown = nil;
static double gWindowOpacity = 1.0;
static double gWindowCornerRadius = 10.0;
static NSRect gPreZoomFrame;
static BOOL gHasPreZoomFrame = NO;

@interface PageyWindow : NSWindow
@end

@implementation PageyWindow
- (BOOL)canBecomeKeyWindow {
    return YES;
}

- (BOOL)canBecomeMainWindow {
    return YES;
}
@end

@interface PageyWindowDelegate : NSObject <NSWindowDelegate>
@end

@implementation PageyWindowDelegate
- (void)windowWillClose:(NSNotification *)note {
    (void)note;
    gofficeStopRunLoop();
}

- (void)windowDidFailToEnterFullScreen:(NSWindow *)window {
    if (window != nil) {
        window.styleMask = NSWindowStyleMaskBorderless | NSWindowStyleMaskResizable | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable;
        window.hasShadow = YES;
        gofficeSyncWindowAppearance(window);
    }
    gofficeOnFullScreenChanged(0);
}
@end

void *GOfficeCreateWindow(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        PageyWindow *win = [[PageyWindow alloc]
            initWithContentRect:NSMakeRect(0, 0, 1280, 840)
                      styleMask:(NSWindowStyleMaskTitled |
                                 NSWindowStyleMaskClosable |
                                 NSWindowStyleMaskMiniaturizable |
                                 NSWindowStyleMaskResizable)
                        backing:NSBackingStoreBuffered
                          defer:NO];
        static PageyWindowDelegate *gWinDelegate = nil;
        if (gWinDelegate == nil) {
            gWinDelegate = [[PageyWindowDelegate alloc] init];
        }
        win.delegate = gWinDelegate;
        win.releasedWhenClosed = NO;
        return (void *)win;
    }
}

@interface PageyRootContainerView : NSView
@property (nonatomic, retain) NSVisualEffectView *backdropView;
@property (nonatomic, assign) BOOL hasAppliedAppearance;
@property (nonatomic, assign) BOOL lastOpaque;
@property (nonatomic, assign) double lastRadius;
@end

@implementation PageyRootContainerView
- (void)dealloc {
    [_backdropView release];
    _backdropView = nil;
    [super dealloc];
}
@end

static NSView *gofficeFindWKWebView(NSView *view) {
    if (view == nil) return nil;
    Class overlayCls = NSClassFromString(@"PageyWebTabOverlayContainer");
    if (overlayCls != Nil && [view isKindOfClass:overlayCls]) {
        return nil;
    }
    if ([view isKindOfClass:[NSVisualEffectView class]]) {
        return nil;
    }
    Class wkCls = NSClassFromString(@"WKWebView");
    if (wkCls != Nil && [view isKindOfClass:wkCls]) {
        return view;
    }
    for (NSView *sub in view.subviews) {
        NSView *found = gofficeFindWKWebView(sub);
        if (found != nil) {
            return found;
        }
    }
    return nil;
}

static NSView *gofficeFindOverlayContainer(NSView *contentView) {
    if (contentView == nil) return nil;
    Class overlayCls = NSClassFromString(@"PageyWebTabOverlayContainer");
    if (overlayCls == Nil) return nil;
    for (NSView *sub in contentView.subviews) {
        if ([sub isKindOfClass:overlayCls]) {
            return sub;
        }
    }
    if (contentView.superview != nil) {
        for (NSView *sub in contentView.superview.subviews) {
            if (sub != contentView && [sub isKindOfClass:overlayCls]) {
                return sub;
            }
        }
    }
    return nil;
}

static void gofficeSyncWindowAppearance(NSWindow *win) {
    if (win == nil) return;
    double radius = ((win.styleMask & NSWindowStyleMaskFullScreen) != 0) ? 0.0 : gWindowCornerRadius;
    NSView *wkView = gofficeFindWKWebView(win.contentView);
    if (![win.contentView isKindOfClass:[PageyRootContainerView class]] && wkView != nil) {
        [wkView retain];
        NSView *overlay = gofficeFindOverlayContainer(win.contentView);
        if (overlay != nil) {
            [overlay retain];
            [overlay removeFromSuperview];
        }
        if (wkView != win.contentView) {
            [wkView removeFromSuperview];
        }
        PageyRootContainerView *root = [[PageyRootContainerView alloc] initWithFrame:win.contentView.frame];
        root.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [win setContentView:root];
        wkView.frame = root.bounds;
        wkView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [root addSubview:wkView];
        if (overlay != nil) {
            overlay.frame = root.bounds;
            overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
            [root addSubview:overlay positioned:NSWindowAbove relativeTo:wkView];
            [overlay release];
        }
        [wkView release];
        [root release];
    }

    PageyRootContainerView *root = [win.contentView isKindOfClass:[PageyRootContainerView class]]
        ? (PageyRootContainerView *)win.contentView
        : nil;
    if (win.contentView != nil) {
        if (radius > 0.5) {
            win.contentView.wantsLayer = YES;
            win.contentView.layer.masksToBounds = YES;
            win.contentView.layer.cornerRadius = radius;
        } else if (win.contentView.wantsLayer || win.contentView.layer != nil) {
            win.contentView.layer.cornerRadius = 0.0;
            win.contentView.layer.masksToBounds = NO;
        }
    }

    if (gWindowOpacity < 0.995) {
        if (root != nil) {
            if (root.backdropView == nil) {
                NSVisualEffectView *fx = [[NSVisualEffectView alloc] initWithFrame:root.bounds];
                fx.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
                fx.blendingMode = NSVisualEffectBlendingModeBehindWindow;
                fx.material = NSVisualEffectMaterialPopover;
                fx.state = NSVisualEffectStateActive;
                root.backdropView = fx;
                [fx release];
            } else {
                root.backdropView.frame = root.bounds;
                root.backdropView.state = NSVisualEffectStateActive;
            }
            if (root.backdropView.superview != root) {
                NSView *rel = (wkView != nil && wkView.superview == root) ? wkView : nil;
                [root addSubview:root.backdropView positioned:NSWindowBelow relativeTo:rel];
            }
        }
        win.opaque = NO;
        win.backgroundColor = [NSColor clearColor];
        if (wkView != nil) {
            [wkView setValue:@NO forKey:@"drawsBackground"];
        }
    } else {
        if (root != nil && root.backdropView != nil) {
            [root.backdropView removeFromSuperview];
            root.backdropView = nil;
        }
        if (wkView != nil) {
            [wkView setValue:@YES forKey:@"drawsBackground"];
        }
        if (radius > 0.5) {
            win.opaque = NO;
            win.backgroundColor = [NSColor clearColor];
        } else {
            win.opaque = YES;
            win.backgroundColor = [NSColor windowBackgroundColor];
        }
    }

    if (root == nil || !root.hasAppliedAppearance || root.lastOpaque != win.opaque || fabs(root.lastRadius - radius) > 0.1) {
        [win invalidateShadow];
        if (root != nil) {
            root.hasAppliedAppearance = YES;
            root.lastOpaque = win.opaque;
            root.lastRadius = radius;
        }
    }
}

void GOfficeConfigureWindow(void *nsWindow) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        win.styleMask = NSWindowStyleMaskBorderless | NSWindowStyleMaskResizable | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable;
        win.hasShadow = YES;
        win.movableByWindowBackground = NO;
        [win setContentMinSize:NSMakeSize(720, 480)];
        win.collectionBehavior |= NSWindowCollectionBehaviorFullScreenPrimary;
        gofficeSyncWindowAppearance(win);
        [win makeKeyAndOrderFront:nil];
        static dispatch_once_t obsOnce;
        dispatch_once(&obsOnce, ^{
            [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown
                                                  handler:^NSEvent *(NSEvent *event) {
                                                      [gLastLeftMouseDown release];
                                                      gLastLeftMouseDown = [event retain];
                                                      return event;
                                                  }];
            NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
            [nc addObserverForName:NSWindowDidEnterFullScreenNotification
                            object:win
                             queue:[NSOperationQueue mainQueue]
                        usingBlock:^(NSNotification *note) {
                            NSWindow *w = (NSWindow *)note.object;
                            if (w != nil) {
                                gofficeSyncWindowAppearance(w);
                            }
                            gofficeOnFullScreenChanged(1);
                        }];
            [nc addObserverForName:NSWindowDidExitFullScreenNotification
                            object:win
                             queue:[NSOperationQueue mainQueue]
                        usingBlock:^(NSNotification *note) {
                            NSWindow *w = (NSWindow *)note.object;
                            if (w != nil) {
                                w.styleMask = NSWindowStyleMaskBorderless | NSWindowStyleMaskResizable | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable;
                                w.hasShadow = YES;
                                gofficeSyncWindowAppearance(w);
                            }
                            gofficeOnFullScreenChanged(0);
                        }];
        });
    }
}

void GOfficeSetWindowCornerRadius(void *nsWindow, double radius) {
    if (nsWindow == NULL) return;
    if (![NSThread isMainThread]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            GOfficeSetWindowCornerRadius(nsWindow, radius);
        });
        return;
    }
    @autoreleasepool {
        gWindowCornerRadius = radius < 0.0 ? 0.0 : radius;
        gofficeSyncWindowAppearance((NSWindow *)nsWindow);
    }
}

void GOfficeSetWindowOpacity(void *nsWindow, double opacity) {
    if (nsWindow == NULL) return;
    if (![NSThread isMainThread]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            GOfficeSetWindowOpacity(nsWindow, opacity);
        });
        return;
    }
    @autoreleasepool {
        gWindowOpacity = opacity;
        gofficeSyncWindowAppearance((NSWindow *)nsWindow);
    }
}

void GOfficeStartWindowDrag(void *nsWindow) {
    if (nsWindow == NULL) return;
    if (([NSEvent pressedMouseButtons] & 1) == 0) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSEvent *ev = [NSApp currentEvent];
        BOOL isDragCandidate = (ev != nil) && (ev.type == NSEventTypeLeftMouseDown || ev.type == NSEventTypeLeftMouseDragged);
        if (!isDragCandidate &&
            gLastLeftMouseDown != nil &&
            gLastLeftMouseDown.window == win &&
            fabs(NSProcessInfo.processInfo.systemUptime - gLastLeftMouseDown.timestamp) < 0.5) {
            ev = gLastLeftMouseDown;
        }
        if (ev != nil && (ev.type == NSEventTypeLeftMouseDown || ev.type == NSEventTypeLeftMouseDragged)) {
            [win performWindowDragWithEvent:ev];
        }
    }
}

void GOfficeZoomWindow(void *nsWindow) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSScreen *scr = win.screen ?: [NSScreen mainScreen];
        NSRect vis = scr ? scr.visibleFrame : win.frame;
        NSRect cur = win.frame;
        BOOL atVisible = fabs(cur.origin.x - vis.origin.x) < 4.0 &&
                         fabs(cur.origin.y - vis.origin.y) < 4.0 &&
                         fabs(cur.size.width - vis.size.width) < 4.0 &&
                         fabs(cur.size.height - vis.size.height) < 4.0;
        if (atVisible && gHasPreZoomFrame) {
            [win setFrame:gPreZoomFrame display:YES animate:YES];
            gHasPreZoomFrame = NO;
        } else if (scr != nil) {
            if (!atVisible) {
                gPreZoomFrame = cur;
                gHasPreZoomFrame = YES;
            }
            [win setFrame:vis display:YES animate:YES];
        }
    }
}

void GOfficeMinimizeWindow(void *nsWindow) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        [(NSWindow *)nsWindow miniaturize:nil];
    }
}

void GOfficeCloseWindow(void *nsWindow) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        [(NSWindow *)nsWindow close];
    }
}

void GOfficeToggleFullScreen(void *nsWindow) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        if ((win.styleMask & NSWindowStyleMaskFullScreen) == 0) {
            win.styleMask |= NSWindowStyleMaskTitled | NSWindowStyleMaskFullSizeContentView;
            win.titleVisibility = NSWindowTitleHidden;
            win.titlebarAppearsTransparent = YES;
            [[win standardWindowButton:NSWindowCloseButton] setHidden:YES];
            [[win standardWindowButton:NSWindowMiniaturizeButton] setHidden:YES];
            [[win standardWindowButton:NSWindowZoomButton] setHidden:YES];
        }
        [win toggleFullScreen:nil];
    }
}

void GOfficeFocusWindow(void *nsWindow) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        [[NSApplication sharedApplication] activateIgnoringOtherApps:YES];
        if (win.isMiniaturized) {
            [win deminiaturize:nil];
        }
        [win makeKeyAndOrderFront:nil];
    }
}

typedef struct {
    int weight;
    int italic;
    const char *path;
} GOfficeFontFaceSpec;

static char *gofficeJoinExistingFontFaces(NSFileManager *fm, const GOfficeFontFaceSpec *specs, size_t count) {
    NSMutableArray<NSString *> *lines = [NSMutableArray array];
    for (size_t i = 0; i < count; i++) {
        NSString *path = [NSString stringWithUTF8String:specs[i].path];
        if (path != nil && [fm fileExistsAtPath:path]) {
            [lines addObject:[NSString stringWithFormat:@"%d\t%d\t%@", specs[i].weight, specs[i].italic, path]];
        }
    }
    if ([lines count] == 0) return NULL;
    const char *utf8 = [lines componentsJoinedByString:@"\n"].UTF8String;
    return utf8 ? strdup(utf8) : NULL;
}

char *GOfficeResolveFontFaces(const char *family) {
    if (family == NULL || family[0] == '\0') return NULL;
    @autoreleasepool {
        NSString *fam = [NSString stringWithUTF8String:family];
        if (fam == nil || fam.length == 0) return NULL;
        NSFileManager *fm = [NSFileManager defaultManager];

        if ([fam caseInsensitiveCompare:@"SF Mono"] == NSOrderedSame) {
            static const GOfficeFontFaceSpec sfMonoOtf[] = {
                {300, 0, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-Light.otf"},
                {300, 1, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-LightItalic.otf"},
                {400, 0, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-Regular.otf"},
                {400, 1, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-RegularItalic.otf"},
                {500, 0, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-Medium.otf"},
                {500, 1, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-MediumItalic.otf"},
                {600, 0, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-Semibold.otf"},
                {600, 1, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-SemiboldItalic.otf"},
                {700, 0, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-Bold.otf"},
                {700, 1, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-BoldItalic.otf"},
                {800, 0, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-Heavy.otf"},
                {800, 1, "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-HeavyItalic.otf"},
            };
            char *res = gofficeJoinExistingFontFaces(fm, sfMonoOtf, sizeof(sfMonoOtf) / sizeof(sfMonoOtf[0]));
            if (res != NULL) return res;
            static const GOfficeFontFaceSpec sfMonoFallback[] = {
                {0, 0, "/System/Library/Fonts/SFNSMono.ttf"},
                {0, 1, "/System/Library/Fonts/SFNSMonoItalic.ttf"},
            };
            return gofficeJoinExistingFontFaces(fm, sfMonoFallback, sizeof(sfMonoFallback) / sizeof(sfMonoFallback[0]));
        }
        if ([fam caseInsensitiveCompare:@"SF Pro"] == NSOrderedSame) {
            static const GOfficeFontFaceSpec sfPro[] = {
                {0, 0, "/System/Library/Fonts/SFNS.ttf"},
                {0, 1, "/System/Library/Fonts/SFNSItalic.ttf"},
            };
            return gofficeJoinExistingFontFaces(fm, sfPro, sizeof(sfPro) / sizeof(sfPro[0]));
        }
        if ([fam caseInsensitiveCompare:@"SF Pro Rounded"] == NSOrderedSame) {
            static const GOfficeFontFaceSpec sfProRounded[] = {
                {0, 0, "/System/Library/Fonts/SFNSRounded.ttf"},
            };
            return gofficeJoinExistingFontFaces(fm, sfProRounded, sizeof(sfProRounded) / sizeof(sfProRounded[0]));
        }

        NSDictionary *attrs = [NSDictionary dictionaryWithObject:fam forKey:(id)kCTFontFamilyNameAttribute];
        CTFontDescriptorRef desc = CTFontDescriptorCreateWithAttributes((CFDictionaryRef)attrs);
        if (desc == NULL) return NULL;
        CFArrayRef matched = CTFontDescriptorCreateMatchingFontDescriptors(desc, NULL);
        CFRelease(desc);
        if (matched == NULL) return NULL;

        NSSet<NSString *> *allowedExts = [NSSet setWithObjects:@"ttf", @"otf", @"ttc", @"woff", @"woff2", nil];
        NSMutableSet<NSString *> *seen = [NSMutableSet set];
        NSMutableArray<NSString *> *lines = [NSMutableArray array];

        for (id item in (NSArray *)matched) {
            CTFontDescriptorRef itemDesc = (CTFontDescriptorRef)item;
            CFTypeRef urlRef = CTFontDescriptorCopyAttribute(itemDesc, kCTFontURLAttribute);
            if (urlRef == NULL) continue;
            if (CFGetTypeID(urlRef) != CFURLGetTypeID()) {
                CFRelease(urlRef);
                continue;
            }
            NSURL *url = (NSURL *)urlRef;
            if (![url isFileURL]) {
                CFRelease(urlRef);
                continue;
            }
            NSString *path = url.path;
            NSString *ext = path != nil ? path.pathExtension.lowercaseString : @"";
            if (path == nil ||
                path.length == 0 ||
                [path hasPrefix:@"/System/Library/Fonts/"] ||
                ![allowedExts containsObject:ext] ||
                ![fm fileExistsAtPath:path]) {
                CFRelease(urlRef);
                continue;
            }

            int weight = 400;
            int italic = 0;
            CFTypeRef traitsRef = CTFontDescriptorCopyAttribute(itemDesc, kCTFontTraitsAttribute);
            if (traitsRef != NULL) {
                if (CFGetTypeID(traitsRef) == CFDictionaryGetTypeID()) {
                    NSDictionary *traits = (NSDictionary *)traitsRef;
                    NSNumber *weightNum = [traits objectForKey:(id)kCTFontWeightTrait];
                    if ([weightNum isKindOfClass:[NSNumber class]]) {
                        double w = [weightNum doubleValue];
                        if (w <= -0.5) weight = 100;
                        else if (w <= -0.35) weight = 200;
                        else if (w <= -0.18) weight = 300;
                        else if (w <= 0.10) weight = 400;
                        else if (w <= 0.25) weight = 500;
                        else if (w <= 0.36) weight = 600;
                        else if (w <= 0.50) weight = 700;
                        else if (w <= 0.65) weight = 800;
                        else weight = 900;
                    }
                    NSNumber *symNum = [traits objectForKey:(id)kCTFontSymbolicTrait];
                    if ([symNum isKindOfClass:[NSNumber class]]) {
                        uint32_t symTrait = [symNum unsignedIntValue];
                        italic = (symTrait & kCTFontTraitItalic) != 0 ? 1 : 0;
                    }
                }
                CFRelease(traitsRef);
            }

            NSString *line = [NSString stringWithFormat:@"%d\t%d\t%@", weight, italic, path];
            if (![seen containsObject:line]) {
                [seen addObject:line];
                [lines addObject:line];
            }
            CFRelease(urlRef);
        }
        CFRelease(matched);

        if ([lines count] == 0) return NULL;
        NSString *joined = [lines componentsJoinedByString:@"\n"];
        const char *utf8 = joined.UTF8String;
        return utf8 ? strdup(utf8) : NULL;
    }
}
