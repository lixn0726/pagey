// Native open/save panels for GOffice.
// Called on the GUI thread via webview.Dispatch; NSApp is already running.
#import <Cocoa/Cocoa.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdlib.h>
#include <string.h>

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
        panel.allowedContentTypes = @[
            [UTType typeWithFilenameExtension:@"xlsx"],
            [UTType typeWithFilenameExtension:@"docx"],
            [UTType typeWithFilenameExtension:@"csv"]
        ];
        if ([panel runModal] == NSModalResponseOK) {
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
        if ([panel runModal] == NSModalResponseOK) {
            const char *p = panel.URL.path.UTF8String;
            return p ? strdup(p) : NULL;
        }
        return NULL;
    }
}
