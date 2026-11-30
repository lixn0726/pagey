#import <Cocoa/Cocoa.h>

@interface PageyDockTilePlugin : NSObject <NSDockTilePlugIn>
@end

@implementation PageyDockTilePlugin

- (void)setDockTile:(NSDockTile *)dockTile {
    if (dockTile == nil) {
        return;
    }
    @autoreleasepool {
        NSBundle *pluginBundle = [NSBundle bundleForClass:[self class]];
        NSString *contentsDir = [[pluginBundle.bundlePath stringByDeletingLastPathComponent]
            stringByDeletingLastPathComponent];
        NSString *iconPath = [[contentsDir stringByAppendingPathComponent:@"Resources"]
            stringByAppendingPathComponent:@"icon.icns"];
        if (![[NSFileManager defaultManager] fileExistsAtPath:iconPath]) {
            return;
        }
        NSImage *img = [[NSImage alloc] initWithContentsOfFile:iconPath];
        if (img == nil) {
            return;
        }
        NSSize sz = dockTile.size;
        if (sz.width <= 0 || sz.height <= 0) {
            sz = NSMakeSize(128.0, 128.0);
        }
        NSImageView *view = [[NSImageView alloc] initWithFrame:NSMakeRect(0.0, 0.0, sz.width, sz.height)];
        view.imageScaling = NSImageScaleProportionallyUpOrDown;
        view.imageAlignment = NSImageAlignCenter;
        view.image = img;
        dockTile.contentView = view;
        [dockTile display];
    }
}

@end
