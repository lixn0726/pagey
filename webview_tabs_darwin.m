// Native child WKWebView tab manager for GOffice online docs & web tabs.
// Compiled in MRC (Manual Retain-Release) mode via CGo on macOS 13+.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

extern void gofficeOnWebTabEvent(char *json);

static NSString *pageySafariUserAgent(void) {
    static NSString *gSafariUserAgent = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        @autoreleasepool {
            NSString *version = @"18.3";
            NSDictionary *plist = [NSDictionary dictionaryWithContentsOfFile:@"/Applications/Safari.app/Contents/Info.plist"];
            id raw = plist[@"CFBundleShortVersionString"];
            if ([raw isKindOfClass:[NSString class]]) {
                NSString *candidate = (NSString *)raw;
                if (candidate.length > 0 && candidate.length <= 16) {
                    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"0123456789."];
                    if ([candidate rangeOfCharacterFromSet:[allowed invertedSet]].location == NSNotFound) {
                        version = candidate;
                    }
                }
            }
            gSafariUserAgent = [[NSString alloc] initWithFormat:
                @"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/%@ Safari/605.1.15",
                version];
        }
    });
    return gSafariUserAgent;
}
static const NSUInteger kPageyMaxHiddenWebViews = 4;
static const NSTimeInterval kPageyHiddenIdleTimeoutSec = 600.0; // 10 min
static const NSTimeInterval kPageyIdleSweepIntervalSec = 60.0;  // 1 min sweep
static void * const kPageyKVOContext = (void *)&kPageyKVOContext;

static NSString * const kPageySelectionMonitorJS =
    @"(function(){"
    @"if(window.__pageyExcerptSelInstalled)return;"
    @"window.__pageyExcerptSelInstalled=true;"
    @"function extractSel(){"
    @"var text='',html='';"
    @"try{"
    @"var sel=window.getSelection?window.getSelection():null;"
    @"if(sel&&sel.rangeCount>0&&!sel.isCollapsed){"
    @"text=sel.toString()||'';"
    @"if(text.length>0){"
    @"var box=document.createElement('div');"
    @"for(var i=0;i<sel.rangeCount;i++){box.appendChild(sel.getRangeAt(i).cloneContents());}"
    @"html=box.innerHTML||'';"
    @"if(html.length>204800)html=html.slice(0,204800);"
    @"}"
    @"}"
    @"}catch(e){}"
    @"if(!text){"
    @"try{"
    @"var ae=document.activeElement;"
    @"if(ae&&(ae.tagName==='TEXTAREA'||(ae.tagName==='INPUT'&&!/^(password|hidden|checkbox|radio|file|button|submit|reset|image|range|color)$/i.test(ae.type||'text')))){"
    @"var s=ae.selectionStart,en=ae.selectionEnd;"
    @"if(typeof s==='number'&&typeof en==='number'&&en>s&&typeof ae.value==='string'){text=ae.value.slice(s,en);}"
    @"}"
    @"}catch(e){}"
    @"}"
    @"var hasSel=!!(text&&text.trim().length>0);"
    @"return{hasSelection:hasSel,text:hasSel?text:'',html:hasSel?html:''};"
    @"}"
    @"function postSel(){"
    @"try{"
    @"var h=window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.pageyExcerptSel;"
    @"if(!h)return;"
    @"var res=extractSel();"
    @"h.postMessage({hasSelection:res.hasSelection,text:res.text,html:res.html,frameUrl:String(location.href||''),isTop:window===window.top});"
    @"}catch(e){}"
    @"}"
    @"var timer=null;"
    @"document.addEventListener('selectionchange',function(){"
    @"if(timer)clearTimeout(timer);"
    @"timer=setTimeout(postSel,80);"
    @"},true);"
    @"document.addEventListener('mousedown',function(e){"
    @"if(e&&e.button===2){if(timer){clearTimeout(timer);timer=null;}postSel();}"
    @"},true);"
    @"document.addEventListener('contextmenu',function(){"
    @"if(timer){clearTimeout(timer);timer=null;}postSel();"
    @"},true);"
    @"})();";

static NSString * const kPageyCaptureSelectionJS =
    @"(function(){"
    @"function grabFromWin(w){"
    @"try{"
    @"var doc=w.document;"
    @"if(!doc)return null;"
    @"var sel=w.getSelection?w.getSelection():null;"
    @"var text='',html='';"
    @"if(sel&&sel.rangeCount>0&&!sel.isCollapsed){"
    @"text=sel.toString()||'';"
    @"if(text.length>0){"
    @"var box=doc.createElement('div');"
    @"for(var i=0;i<sel.rangeCount;i++){box.appendChild(sel.getRangeAt(i).cloneContents());}"
    @"html=box.innerHTML||'';"
    @"if(html.length>204800)html=html.slice(0,204800);"
    @"}"
    @"}"
    @"if(!text){"
    @"var ae=doc.activeElement;"
    @"if(ae&&(ae.tagName==='TEXTAREA'||(ae.tagName==='INPUT'&&!/^(password|hidden|checkbox|radio|file|button|submit|reset|image|range|color)$/i.test(ae.type||'text')))){"
    @"try{"
    @"var s=ae.selectionStart,en=ae.selectionEnd;"
    @"if(typeof s==='number'&&typeof en==='number'&&en>s&&typeof ae.value==='string'){text=ae.value.slice(s,en);}"
    @"}catch(e){}"
    @"}"
    @"}"
    @"if(text&&text.trim().length>0){return{text:text,html:html};}"
    @"var frames=doc.querySelectorAll('iframe, frame');"
    @"for(var j=0;j<frames.length;j++){"
    @"try{"
    @"var cw=frames[j].contentWindow;"
    @"if(cw){var sub=grabFromWin(cw);if(sub&&sub.text)return sub;}"
    @"}catch(e){}"
    @"}"
    @"}catch(e){}"
    @"return null;"
    @"}"
    @"var res=grabFromWin(window)||{text:'',html:''};"
    @"return{text:res.text||'',html:res.html||'',url:String(location.href||''),title:String(document.title||'')};"
    @"})();";

@class PageyWebTabManager;

@protocol PageyWebTabFocusSink <NSObject>
- (void)emitFocusForTabId:(NSString *)tabId;
- (void)clearFocusForTabId:(NSString *)tabId;
- (NSMenuItem *)buildExcerptMenuItemForTabId:(NSString *)tabId;
@end

@interface PageyWeakScriptMessageHandler : NSObject <WKScriptMessageHandler>
@property (nonatomic, assign) PageyWebTabManager *manager;
@end

#pragma mark - PageyWebTabOverlayContainer

@interface PageyWebTabOverlayContainer : NSView
@end

@implementation PageyWebTabOverlayContainer

- (BOOL)isFlipped {
    return YES;
}

- (NSView *)hitTest:(NSPoint)point {
    if (self.hidden || self.alphaValue <= 0.01 || !NSPointInRect(point, self.frame)) {
        return nil;
    }
    NSPoint localPoint = [self convertPoint:point fromView:self.superview];
    for (NSView *sub in [self.subviews reverseObjectEnumerator]) {
        if (sub.hidden || sub.alphaValue <= 0.01) {
            continue;
        }
        NSView *hit = [sub hitTest:localPoint];
        if (hit != nil) {
            return hit;
        }
    }
    return nil;
}

@end

#pragma mark - PageyChildWebView

@interface PageyChildWebView : WKWebView
@property (nonatomic, copy) NSString *pageyTabId;
@property (nonatomic, assign) id<PageyWebTabFocusSink> pageyManager;
@property (nonatomic, copy) NSString *lastSelectionText;
@property (nonatomic, copy) NSString *lastSelectionHTML;
@property (nonatomic, copy) NSString *lastSelectionFrameURL;
@property (nonatomic, assign) double lastSelectionTime;
@end

@implementation PageyChildWebView

- (void)dealloc {
    [_pageyTabId release];
    _pageyTabId = nil;
    [_lastSelectionText release];
    _lastSelectionText = nil;
    [_lastSelectionHTML release];
    _lastSelectionHTML = nil;
    [_lastSelectionFrameURL release];
    _lastSelectionFrameURL = nil;
    _pageyManager = nil;
    [super dealloc];
}

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    NSResponder *fr = self.window.firstResponder;
    BOOL isActiveResponder = (fr == self) ||
                             ([fr isKindOfClass:[NSView class]] && [(NSView *)fr isDescendantOf:self]);
    if (isActiveResponder) {
        NSEventModifierFlags mods = event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
        BOOL hasCmd = (mods & NSEventModifierFlagCommand) != 0;
        BOOL hasCtrlOrOpt = (mods & (NSEventModifierFlagControl | NSEventModifierFlagOption)) != 0;
        if (hasCmd && !hasCtrlOrOpt) {
            BOOL hasShift = (mods & NSEventModifierFlagShift) != 0;
            NSString *chars = event.charactersIgnoringModifiers.lowercaseString;
            if ([chars isEqualToString:@"c"] && !hasShift) {
                [NSApp sendAction:@selector(copy:) to:nil from:self];
                return YES;
            }
            if ([chars isEqualToString:@"v"] && !hasShift) {
                [NSApp sendAction:@selector(paste:) to:nil from:self];
                return YES;
            }
            if ([chars isEqualToString:@"x"] && !hasShift) {
                [NSApp sendAction:@selector(cut:) to:nil from:self];
                return YES;
            }
            if ([chars isEqualToString:@"a"] && !hasShift) {
                [NSApp sendAction:@selector(selectAll:) to:nil from:self];
                return YES;
            }
            if ([chars isEqualToString:@"z"]) {
                SEL sel = hasShift ? NSSelectorFromString(@"redo:") : NSSelectorFromString(@"undo:");
                [NSApp sendAction:sel to:nil from:self];
                return YES;
            }
            if ([chars isEqualToString:@"r"] && !hasShift) {
                [self reload];
                return YES;
            }
            if ([chars isEqualToString:@"["] && !hasShift) {
                if ([self canGoBack]) {
                    [self goBack];
                    return YES;
                }
            }
            if ([chars isEqualToString:@"]"] && !hasShift) {
                if ([self canGoForward]) {
                    [self goForward];
                    return YES;
                }
            }
        }
    }
    return [super performKeyEquivalent:event];
}

- (BOOL)pageyIsFirstResponder {
    NSResponder *fr = self.window.firstResponder;
    return (fr == self) ||
           ([fr isKindOfClass:[NSView class]] && [(NSView *)fr isDescendantOf:self]);
}

- (void)mouseDown:(NSEvent *)event {
    BOOL wasFocused = [self pageyIsFirstResponder];
    [super mouseDown:event];
    if (!wasFocused) {
        [self.pageyManager emitFocusForTabId:self.pageyTabId];
    }
}

- (BOOL)becomeFirstResponder {
    BOOL ok = [super becomeFirstResponder];
    if (ok) {
        [self.pageyManager emitFocusForTabId:self.pageyTabId];
    }
    return ok;
}

- (BOOL)resignFirstResponder {
    BOOL ok = [super resignFirstResponder];
    if (ok) {
        [self.pageyManager clearFocusForTabId:self.pageyTabId];
    }
    return ok;
}

- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
    [super willOpenMenu:menu withEvent:event];
    if (menu == nil || self.pageyManager == nil) {
        return;
    }
    NSInteger copyIndex = -1;
    BOOL hasCopyItem = NO;
    NSArray<NSMenuItem *> *items = menu.itemArray;
    for (NSInteger i = 0; i < (NSInteger)items.count; i++) {
        NSMenuItem *item = items[(NSUInteger)i];
        if (item.isSeparatorItem) continue;
        BOOL isCopy = ([item.identifier isEqualToString:@"WKMenuItemIdentifierCopy"] ||
                       item.action == @selector(copy:));
        if (isCopy) {
            copyIndex = i;
            if (item.enabled) {
                hasCopyItem = YES;
            }
            break;
        }
    }
    BOOL hasSelection = hasCopyItem || (self.lastSelectionText.length > 0);
    if (!hasSelection) {
        return;
    }
    NSMenuItem *excerptItem = [self.pageyManager buildExcerptMenuItemForTabId:self.pageyTabId];
    if (excerptItem == nil) {
        return;
    }
    if (copyIndex >= 0) {
        NSInteger insertIdx = copyIndex + 1;
        [menu insertItem:excerptItem atIndex:insertIdx];
        NSInteger afterIdx = insertIdx + 1;
        if (afterIdx < menu.numberOfItems && ![menu itemAtIndex:afterIdx].isSeparatorItem) {
            [menu insertItem:[NSMenuItem separatorItem] atIndex:afterIdx];
        }
    } else {
        [menu insertItem:excerptItem atIndex:0];
        if (menu.numberOfItems > 1 && ![menu itemAtIndex:1].isSeparatorItem) {
            [menu insertItem:[NSMenuItem separatorItem] atIndex:1];
        }
    }
}

@end

#pragma mark - PageyWebTabEntry

@interface PageyWebTabEntry : NSObject
@property (nonatomic, copy) NSString *tabId;
@property (nonatomic, copy) NSString *url;
@property (nonatomic, retain) PageyChildWebView *webView;
@property (nonatomic, assign) id kvoObserver;
@property (nonatomic, assign) BOOL observing;
@property (nonatomic, assign) BOOL logicalVisible;
@property (nonatomic, assign) BOOL mediaSuspended;
@property (nonatomic, assign) NSRect lastBounds;
@property (nonatomic, assign) double lastAccessTime;
@property (nonatomic, assign) double zoomFactor;
@property (nonatomic, assign) BOOL stateEmitScheduled;
@property (nonatomic, assign) BOOL stateEmitUrgent;
@property (nonatomic, copy) NSString *lastEmittedURL;
@property (nonatomic, copy) NSString *lastEmittedTitle;
@property (nonatomic, assign) BOOL lastEmittedLoading;
@property (nonatomic, assign) NSInteger lastEmittedProgressStep;
@property (nonatomic, assign) BOOL lastEmittedCanGoBack;
@property (nonatomic, assign) BOOL lastEmittedCanGoForward;
@property (nonatomic, assign) BOOL hasCommittedNavigation;
@property (nonatomic, assign) BOOL mainFrameFinished;
@property (nonatomic, assign) BOOL lastEmittedCommitted;
- (void)stopObserving;
@end

@implementation PageyWebTabEntry

- (instancetype)init {
    self = [super init];
    if (self != nil) {
        _zoomFactor = 1.0;
        _lastBounds = NSZeroRect;
        _lastAccessTime = CFAbsoluteTimeGetCurrent();
        _lastEmittedProgressStep = -1;
    }
    return self;
}

- (void)stopObserving {
    if (_observing && _webView != nil && _kvoObserver != nil) {
        for (NSString *keyPath in @[@"title", @"URL", @"loading", @"estimatedProgress", @"canGoBack", @"canGoForward"]) {
            [_webView removeObserver:_kvoObserver forKeyPath:keyPath context:kPageyKVOContext];
        }
    }
    _observing = NO;
    _kvoObserver = nil;
}

- (void)dealloc {
    [self stopObserving];
    [_tabId release];
    _tabId = nil;
    [_url release];
    _url = nil;
    [_lastEmittedURL release];
    _lastEmittedURL = nil;
    [_lastEmittedTitle release];
    _lastEmittedTitle = nil;
    [_webView release];
    _webView = nil;
    [super dealloc];
}

@end

#pragma mark - PageyPopupPanel

@interface PageyPopupPanel : NSPanel
@property (nonatomic, retain) WKWebView *popupWebView;
@property (nonatomic, assign) PageyWebTabManager *manager;
@end

@implementation PageyPopupPanel

- (void)dealloc {
    [_popupWebView release];
    _popupWebView = nil;
    _manager = nil;
    [super dealloc];
}

@end

#pragma mark - PageySnapshotCollector

@interface PageySnapshotCollector : NSObject
@property (nonatomic, retain) NSMutableDictionary<NSString *, NSString *> *snapshots;
@property (nonatomic, retain) NSLock *lock;
@property (nonatomic, assign) dispatch_semaphore_t sem;
@property (nonatomic, assign) NSInteger remaining;
@end

@implementation PageySnapshotCollector

- (instancetype)init {
    self = [super init];
    if (self != nil) {
        _snapshots = [[NSMutableDictionary alloc] init];
        _lock = [[NSLock alloc] init];
        _sem = dispatch_semaphore_create(0);
    }
    return self;
}

- (void)dealloc {
    if (_sem != NULL) {
        dispatch_release(_sem);
        _sem = NULL;
    }
    [_snapshots release];
    _snapshots = nil;
    [_lock release];
    _lock = nil;
    [super dealloc];
}

@end

#pragma mark - PageySelectionCollector

@interface PageySelectionCollector : NSObject
@property (nonatomic, retain) NSLock *lock;
@property (nonatomic, assign) dispatch_semaphore_t sem;
@property (nonatomic, copy) NSString *text;
@property (nonatomic, copy) NSString *html;
@property (nonatomic, copy) NSString *url;
@property (nonatomic, copy) NSString *title;
@property (nonatomic, assign) BOOL fromClipboard;
@property (nonatomic, assign) BOOL finished;
- (void)finishWithText:(NSString *)text
                  html:(NSString *)html
                   url:(NSString *)url
                 title:(NSString *)title
         fromClipboard:(BOOL)fromClipboard;
@end

@implementation PageySelectionCollector

- (instancetype)init {
    self = [super init];
    if (self != nil) {
        _lock = [[NSLock alloc] init];
        _sem = dispatch_semaphore_create(0);
    }
    return self;
}

- (void)finishWithText:(NSString *)text
                  html:(NSString *)html
                   url:(NSString *)url
                 title:(NSString *)title
         fromClipboard:(BOOL)fromClipboard {
    [self.lock lock];
    if (!self.finished) {
        self.finished = YES;
        self.text = text ?: @"";
        self.html = html ?: @"";
        self.url = url ?: @"";
        self.title = title ?: @"";
        self.fromClipboard = fromClipboard;
    }
    [self.lock unlock];
    dispatch_semaphore_signal(self.sem);
}

- (void)dealloc {
    if (_sem != NULL) {
        dispatch_release(_sem);
        _sem = NULL;
    }
    [_lock release];
    _lock = nil;
    [_text release];
    _text = nil;
    [_html release];
    _html = nil;
    [_url release];
    _url = nil;
    [_title release];
    _title = nil;
    [super dealloc];
}

@end

#pragma mark - PageyWebTabManager

@interface PageyWebTabManager : NSObject <WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSWindowDelegate, PageyWebTabFocusSink>
@property (nonatomic, assign) NSWindow *window;
@property (nonatomic, retain) PageyWebTabOverlayContainer *container;
@property (nonatomic, retain) NSMutableDictionary<NSString *, PageyWebTabEntry *> *entries;
@property (nonatomic, retain) NSMutableArray<PageyPopupPanel *> *popupPanels;
@property (nonatomic, retain) NSMutableDictionary<NSValue *, NSString *> *downloadTabIds;
@property (nonatomic, retain) NSMutableDictionary<NSValue *, NSString *> *downloadPaths;
@property (nonatomic, copy) NSString *lastFocusedTabId;
@property (nonatomic, assign) BOOL suspended;
@property (nonatomic, assign) dispatch_source_t idleTimer;
@property (nonatomic, retain) PageyChildWebView *warmWebView;
@property (nonatomic, assign) BOOL warmupScheduled;
@property (nonatomic, retain) NSDictionary *excerptMenuSpec;
- (void)handleExcerptScriptMessage:(WKScriptMessage *)message;
@end

@implementation PageyWeakScriptMessageHandler

- (void)dealloc {
    _manager = nil;
    [super dealloc];
}

- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)userContentController;
    [self.manager handleExcerptScriptMessage:message];
}

@end

static NSMapTable<NSWindow *, PageyWebTabManager *> *gPageyManagers = nil;

@implementation PageyWebTabManager

+ (PageyWebTabManager *)managerForWindow:(NSWindow *)win create:(BOOL)create {
    if (win == nil) {
        return nil;
    }
    if (gPageyManagers == nil) {
        gPageyManagers = [[NSMapTable weakToStrongObjectsMapTable] retain];
    }
    PageyWebTabManager *mgr = [gPageyManagers objectForKey:win];
    if (mgr == nil && create) {
        mgr = [[[PageyWebTabManager alloc] initWithWindow:win] autorelease];
        [gPageyManagers setObject:mgr forKey:win];
    }
    return mgr;
}

+ (void)destroyManagerForWindow:(NSWindow *)win {
    if (win == nil || gPageyManagers == nil) {
        return;
    }
    PageyWebTabManager *mgr = [gPageyManagers objectForKey:win];
    if (mgr != nil) {
        [mgr destroyAll];
        [gPageyManagers removeObjectForKey:win];
    }
}

- (instancetype)initWithWindow:(NSWindow *)win {
    self = [super init];
    if (self != nil) {
        _window = win;
        _entries = [[NSMutableDictionary alloc] init];
        _popupPanels = [[NSMutableArray alloc] init];
        _downloadTabIds = [[NSMutableDictionary alloc] init];
        _downloadPaths = [[NSMutableDictionary alloc] init];
    }
    return self;
}

- (void)stopIdleTimer {
    if (_idleTimer != NULL) {
        dispatch_source_cancel(_idleTimer);
        dispatch_release(_idleTimer);
        _idleTimer = NULL;
    }
}

- (void)dealloc {
    [self stopIdleTimer];
    [self destroyAll];
    [_warmWebView release];
    _warmWebView = nil;
    [_entries release];
    _entries = nil;
    [_popupPanels release];
    _popupPanels = nil;
    [_downloadTabIds release];
    _downloadTabIds = nil;
    [_downloadPaths release];
    _downloadPaths = nil;
    [_lastFocusedTabId release];
    _lastFocusedTabId = nil;
    [_excerptMenuSpec release];
    _excerptMenuSpec = nil;
    [_container release];
    _container = nil;
    [super dealloc];
}

- (void)ensureContainer {
    if (self.window == nil) return;
    NSView *cv = self.window.contentView;
    if (cv == nil) return;

    if (self.container == nil) {
        PageyWebTabOverlayContainer *c = [[PageyWebTabOverlayContainer alloc] initWithFrame:cv.bounds];
        c.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        self.container = c;
        [c release];
    }
    if (self.container.superview != cv) {
        self.container.frame = cv.bounds;
        [cv addSubview:self.container positioned:NSWindowAbove relativeTo:nil];
    } else if ([cv.subviews lastObject] != self.container) {
        [cv addSubview:self.container positioned:NSWindowAbove relativeTo:nil];
    }
}

- (void)attachKVOToWebView:(PageyChildWebView *)wv forEntry:(PageyWebTabEntry *)entry {
    if (wv == nil || entry == nil || entry.observing) return;
    for (NSString *keyPath in @[@"title", @"URL", @"loading", @"estimatedProgress", @"canGoBack", @"canGoForward"]) {
        [wv addObserver:self
             forKeyPath:keyPath
                options:NSKeyValueObservingOptionNew
                context:kPageyKVOContext];
    }
    entry.kvoObserver = self;
    entry.observing = YES;
}

- (void)detachEntryWebView:(PageyWebTabEntry *)entry {
    if (entry == nil) return;
    entry.stateEmitScheduled = NO;
    entry.stateEmitUrgent = NO;
    entry.lastEmittedProgressStep = -1;
    entry.lastEmittedURL = nil;
    entry.lastEmittedTitle = nil;
    entry.hasCommittedNavigation = NO;
    entry.mainFrameFinished = NO;
    entry.lastEmittedCommitted = NO;
    entry.mediaSuspended = NO;
    if (entry.webView == nil) return;
    NSString *currentURL = entry.webView.URL.absoluteString;
    if (currentURL != nil && currentURL.length > 0) {
        entry.url = currentURL;
    }
    [entry.webView stopLoading];
    if (@available(macOS 12.0, *)) {
        [entry.webView setAllMediaPlaybackSuspended:YES completionHandler:nil];
        [entry.webView closeAllMediaPresentationsWithCompletionHandler:nil];
    }
    [entry stopObserving];
    [entry.webView.configuration.userContentController removeScriptMessageHandlerForName:@"pageyExcerptSel"];
    entry.webView.navigationDelegate = nil;
    entry.webView.UIDelegate = nil;
    entry.webView.pageyManager = nil;
    [entry.webView removeFromSuperview];
    entry.webView = nil;
}

- (void)evictIdleHiddenWebViews {
    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    BOOL anyLive = NO;
    NSArray<PageyWebTabEntry *> *snapshot = [[self.entries.allValues copy] autorelease];
    for (PageyWebTabEntry *entry in snapshot) {
        if (entry.webView == nil) continue;
        if (!entry.logicalVisible && (now - entry.lastAccessTime) >= kPageyHiddenIdleTimeoutSec) {
            [self detachEntryWebView:entry];
        } else {
            anyLive = YES;
        }
    }
    if (!anyLive) {
        [self stopIdleTimer];
    }
}

- (void)ensureIdleTimerRunning {
    if (_idleTimer != NULL || self.window == nil) return;
    NSWindow *win = self.window;
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    if (timer == NULL) return;
    uint64_t intervalNs = (uint64_t)(kPageyIdleSweepIntervalSec * NSEC_PER_SEC);
    dispatch_source_set_timer(timer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)intervalNs), intervalNs, (uint64_t)(5 * NSEC_PER_SEC));
    dispatch_source_set_event_handler(timer, ^{
        @autoreleasepool {
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            if (mgr != nil) {
                [mgr evictIdleHiddenWebViews];
            }
        }
    });
    _idleTimer = timer;
    dispatch_resume(timer);
}

- (void)evictHiddenIfNeededExcluding:(NSString *)excludeTabId {
    NSMutableArray<PageyWebTabEntry *> *hidden = [NSMutableArray array];
    for (PageyWebTabEntry *entry in self.entries.allValues) {
        if (entry.webView != nil && !entry.logicalVisible) {
            if (excludeTabId != nil && [entry.tabId isEqualToString:excludeTabId]) {
                continue;
            }
            [hidden addObject:entry];
        }
    }
    if (hidden.count <= kPageyMaxHiddenWebViews) {
        return;
    }
    [hidden sortUsingComparator:^NSComparisonResult(PageyWebTabEntry *a, PageyWebTabEntry *b) {
        if (a.lastAccessTime < b.lastAccessTime) return NSOrderedAscending;
        if (a.lastAccessTime > b.lastAccessTime) return NSOrderedDescending;
        return NSOrderedSame;
    }];
    NSUInteger toEvict = hidden.count - kPageyMaxHiddenWebViews;
    for (NSUInteger i = 0; i < toEvict; i++) {
        [self detachEntryWebView:hidden[i]];
    }
}

- (WKWebViewConfiguration *)makeChildConfiguration {
    WKWebViewConfiguration *cfg = [[[WKWebViewConfiguration alloc] init] autorelease];
    cfg.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
    cfg.preferences.javaScriptCanOpenWindowsAutomatically = YES;
    cfg.defaultWebpagePreferences.preferredContentMode = WKContentModeDesktop;

    WKUserContentController *ucc = cfg.userContentController;
    WKUserScript *script = [[[WKUserScript alloc] initWithSource:kPageySelectionMonitorJS
                                                   injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                                                forMainFrameOnly:NO] autorelease];
    [ucc addUserScript:script];
    PageyWeakScriptMessageHandler *handler = [[[PageyWeakScriptMessageHandler alloc] init] autorelease];
    handler.manager = self;
    [ucc addScriptMessageHandler:handler name:@"pageyExcerptSel"];
    return cfg;
}

- (PageyChildWebView *)allocateBlankWebViewWithFrame:(NSRect)frame {
    WKWebViewConfiguration *cfg = [self makeChildConfiguration];
    PageyChildWebView *wv = [[[PageyChildWebView alloc] initWithFrame:frame configuration:cfg] autorelease];
    wv.customUserAgent = pageySafariUserAgent();
    wv.allowsBackForwardNavigationGestures = YES;
    wv.allowsMagnification = YES;
    if (@available(macOS 12.0, *)) {
        wv.underPageBackgroundColor = [NSColor windowBackgroundColor];
    }
    return wv;
}

- (void)scheduleWarmupAfterSeconds:(double)delaySec {
    if (self.warmWebView != nil || self.warmupScheduled || self.window == nil) {
        return;
    }
    self.warmupScheduled = YES;
    NSWindow *win = self.window;
    int64_t delayNs = (int64_t)(fmax(0.0, delaySec) * (double)NSEC_PER_SEC);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delayNs), dispatch_get_main_queue(), ^{
        @autoreleasepool {
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            if (mgr == nil) {
                return;
            }
            mgr.warmupScheduled = NO;
            if (mgr.warmWebView != nil || mgr.window == nil) {
                return;
            }
            NSUInteger liveCount = 0;
            for (PageyWebTabEntry *entry in mgr.entries.allValues) {
                if (entry.webView != nil) {
                    liveCount += 1;
                }
            }
            if (liveCount >= kPageyMaxHiddenWebViews + 2) {
                return;
            }
            PageyChildWebView *wv = [mgr allocateBlankWebViewWithFrame:NSMakeRect(0, 0, 800, 600)];
            [wv evaluateJavaScript:@"void 0" completionHandler:nil];
            mgr.warmWebView = wv;
        }
    });
}

- (PageyChildWebView *)createWebViewForEntry:(PageyWebTabEntry *)entry {
    if (entry == nil) return nil;
    if (entry.webView != nil) return entry.webView;

    [self ensureContainer];
    if (self.container == nil) return nil;

    NSRect frame = NSIsEmptyRect(entry.lastBounds) ? NSMakeRect(0, 0, 800, 600) : entry.lastBounds;
    PageyChildWebView *wv = nil;
    if (self.warmWebView != nil) {
        wv = [self.warmWebView retain];
        self.warmWebView = nil;
        wv.frame = frame;
        [self scheduleWarmupAfterSeconds:1.5];
    } else {
        wv = [[self allocateBlankWebViewWithFrame:frame] retain];
    }

    wv.pageyTabId = entry.tabId;
    wv.pageyManager = self;
    wv.navigationDelegate = self;
    wv.UIDelegate = self;
    if (entry.zoomFactor > 0.1) {
        wv.pageZoom = entry.zoomFactor;
    }
    wv.hidden = self.suspended || !entry.logicalVisible;

    entry.hasCommittedNavigation = NO;
    entry.mainFrameFinished = NO;
    [wv setValue:@NO forKey:@"drawsBackground"];

    [self attachKVOToWebView:wv forEntry:entry];
    [self.container addSubview:wv];
    entry.webView = wv;
    [wv release];

    [self evictHiddenIfNeededExcluding:entry.tabId];
    [self ensureIdleTimerRunning];
    return entry.webView;
}

- (void)loadURLString:(NSString *)urlStr intoWebView:(WKWebView *)wv {
    if (wv == nil || urlStr == nil || urlStr.length == 0) return;
    NSURL *nsurl = [NSURL URLWithString:urlStr];
    if (nsurl == nil) return;
    NSURLRequest *req = [NSURLRequest requestWithURL:nsurl];
    [wv loadRequest:req];
}

- (void)emitEvent:(NSDictionary *)dict {
    if (dict == nil || ![NSJSONSerialization isValidJSONObject:dict]) return;
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:&err];
    if (data == nil || err != nil) return;
    NSString *jsonStr = [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] autorelease];
    if (jsonStr == nil || jsonStr.length == 0) return;
    const char *utf8 = jsonStr.UTF8String;
    if (utf8 != NULL) {
        gofficeOnWebTabEvent((char *)utf8);
    }
}

- (void)emitFocusForTabId:(NSString *)tabId {
    if (tabId == nil || tabId.length == 0) return;
    if ([self.lastFocusedTabId isEqualToString:tabId]) {
        return;
    }
    self.lastFocusedTabId = tabId;
    [self emitEvent:@{
        @"type": @"focus",
        @"tabId": tabId,
    }];
}

- (void)clearFocusForTabId:(NSString *)tabId {
    if (tabId == nil || tabId.length == 0) return;
    if ([self.lastFocusedTabId isEqualToString:tabId]) {
        self.lastFocusedTabId = nil;
    }
}

#pragma mark - Tab Lifecycle Operations

- (void)syncWebViewBoundsForEntry:(PageyWebTabEntry *)entry frame:(NSRect)frame visible:(BOOL)visible {
    if (entry == nil || entry.webView == nil) return;
    if (!NSEqualRects(entry.webView.frame, frame)) {
        entry.webView.frame = frame;
    }
    BOOL shouldHide = self.suspended || !visible;
    if (entry.webView.hidden != shouldHide) {
        entry.webView.hidden = shouldHide;
    }
    BOOL wantMediaSuspended = !visible;
    if (entry.mediaSuspended != wantMediaSuspended) {
        entry.mediaSuspended = wantMediaSuspended;
        if (@available(macOS 12.0, *)) {
            [entry.webView setAllMediaPlaybackSuspended:wantMediaSuspended completionHandler:nil];
        }
    }
    if (visible && self.container != nil &&
        (entry.webView.superview != self.container || [self.container.subviews lastObject] != entry.webView)) {
        [self.container addSubview:entry.webView positioned:NSWindowAbove relativeTo:nil];
    }
}

- (void)openTab:(NSString *)tabId url:(NSString *)url hasBounds:(BOOL)hasBounds frame:(NSRect)frame visible:(BOOL)visible {
    if (tabId == nil || tabId.length == 0) return;
    if (hasBounds) {
        [self ensureContainer];
    }
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil) {
        entry = [[[PageyWebTabEntry alloc] init] autorelease];
        entry.tabId = tabId;
        entry.url = url ?: @"";
        entry.logicalVisible = NO;
        self.entries[tabId] = entry;
    }
    entry.lastAccessTime = CFAbsoluteTimeGetCurrent();

    BOOL hadWebView = (entry.webView != nil);
    BOOL urlChanged = (url != nil && url.length > 0 && ![entry.url isEqualToString:url]);
    if (url != nil && url.length > 0) {
        entry.url = url;
    }
    if (hasBounds) {
        entry.lastBounds = frame;
        entry.logicalVisible = visible;
    }

    PageyChildWebView *wv = entry.webView ?: [self createWebViewForEntry:entry];
    if (hadWebView && hasBounds && wv != nil) {
        [self syncWebViewBoundsForEntry:entry frame:frame visible:visible];
    } else if (!hadWebView && hasBounds && wv != nil) {
        BOOL wantMediaSuspended = !visible;
        if (entry.mediaSuspended != wantMediaSuspended) {
            entry.mediaSuspended = wantMediaSuspended;
            if (@available(macOS 12.0, *)) {
                [wv setAllMediaPlaybackSuspended:wantMediaSuspended completionHandler:nil];
            }
        }
    }
    if (wv != nil && (!hadWebView || urlChanged) && entry.url.length > 0) {
        entry.mainFrameFinished = NO;
        [self loadURLString:entry.url intoWebView:wv];
        [self emitStateNowForTabId:tabId];
    }
    [self evictHiddenIfNeededExcluding:tabId];
}

- (void)setBoundsForTab:(NSString *)tabId frame:(NSRect)frame visible:(BOOL)visible {
    if (tabId == nil || tabId.length == 0) return;
    [self ensureContainer];

    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil) {
        entry = [[[PageyWebTabEntry alloc] init] autorelease];
        entry.tabId = tabId;
        self.entries[tabId] = entry;
    }
    BOOL wasVisible = entry.logicalVisible;
    entry.lastBounds = frame;
    entry.logicalVisible = visible;
    if (visible || (wasVisible && !visible)) {
        entry.lastAccessTime = CFAbsoluteTimeGetCurrent();
    }

    if (visible && entry.webView == nil && entry.url.length > 0) {
        PageyChildWebView *wv = [self createWebViewForEntry:entry];
        if (wv != nil) {
            entry.mainFrameFinished = NO;
            [self loadURLString:entry.url intoWebView:wv];
            [self emitStateNowForTabId:tabId];
        }
    }

    if (entry.webView != nil) {
        [self syncWebViewBoundsForEntry:entry frame:frame visible:visible];
    }
    [self evictHiddenIfNeededExcluding:visible ? tabId : nil];
}

- (void)navigateTab:(NSString *)tabId url:(NSString *)url {
    if (tabId == nil || tabId.length == 0) return;
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil) {
        [self openTab:tabId url:url hasBounds:NO frame:NSZeroRect visible:NO];
        return;
    }
    entry.lastAccessTime = CFAbsoluteTimeGetCurrent();
    if (url != nil && url.length > 0) {
        entry.url = url;
    }
    if (entry.webView == nil) {
        PageyChildWebView *wv = [self createWebViewForEntry:entry];
        if (wv != nil && entry.url.length > 0) {
            entry.mainFrameFinished = NO;
            [self loadURLString:entry.url intoWebView:wv];
        }
        return;
    }
    if (url != nil && url.length > 0) {
        entry.mainFrameFinished = NO;
        [self loadURLString:url intoWebView:entry.webView];
    }
}

- (void)goBackTab:(NSString *)tabId {
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry.webView != nil && [entry.webView canGoBack]) {
        [entry.webView goBack];
    }
}

- (void)goForwardTab:(NSString *)tabId {
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry.webView != nil && [entry.webView canGoForward]) {
        [entry.webView goForward];
    }
}

- (void)reloadTab:(NSString *)tabId {
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil) return;
    entry.lastAccessTime = CFAbsoluteTimeGetCurrent();
    if (entry.webView == nil && entry.url.length > 0) {
        PageyChildWebView *wv = [self createWebViewForEntry:entry];
        if (wv != nil) {
            entry.mainFrameFinished = NO;
            [self loadURLString:entry.url intoWebView:wv];
        }
        return;
    }
    if (entry.webView != nil) {
        entry.mainFrameFinished = NO;
        [entry.webView reload];
    }
}

- (void)stopTab:(NSString *)tabId {
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry.webView != nil) {
        [entry.webView stopLoading];
    }
}

- (void)setZoomForTab:(NSString *)tabId zoom:(double)zoom {
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil) return;
    double clamped = fmax(0.25, fmin(4.0, zoom));
    entry.zoomFactor = clamped;
    if (entry.webView != nil) {
        entry.webView.pageZoom = clamped;
    }
}

- (void)findInTab:(NSString *)tabId query:(NSString *)query backwards:(BOOL)backwards {
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil || entry.webView == nil) return;
    if (query == nil || query.length == 0) {
        [entry.webView evaluateJavaScript:@"window.getSelection().removeAllRanges()" completionHandler:nil];
        return;
    }
    WKFindConfiguration *cfg = [[[WKFindConfiguration alloc] init] autorelease];
    cfg.backwards = backwards;
    cfg.caseSensitive = NO;
    cfg.wraps = YES;
    [entry.webView findString:query withConfiguration:cfg completionHandler:^(WKFindResult *result) {
        (void)result;
    }];
}

- (void)clearFindInTab:(NSString *)tabId {
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil || entry.webView == nil) return;
    [entry.webView evaluateJavaScript:@"window.getSelection().removeAllRanges()" completionHandler:nil];
}

- (void)focusTab:(NSString *)tabId {
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil) return;
    entry.lastAccessTime = CFAbsoluteTimeGetCurrent();
    if (entry.webView != nil && self.window != nil) {
        [self.window makeFirstResponder:entry.webView];
    }
}

- (void)closeTab:(NSString *)tabId {
    if (tabId == nil || tabId.length == 0) return;
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil) return;
    [self detachEntryWebView:entry];
    [self.entries removeObjectForKey:tabId];
    if ([self.lastFocusedTabId isEqualToString:tabId]) {
        self.lastFocusedTabId = nil;
    }
}

- (void)setSuspendedImmediate:(BOOL)suspended {
    self.suspended = suspended;
    for (PageyWebTabEntry *entry in self.entries.allValues) {
        if (entry.webView != nil) {
            entry.webView.hidden = suspended || !entry.logicalVisible;
        }
    }
}

- (void)destroyAll {
    [self stopIdleTimer];
    if (self.warmWebView != nil) {
        [self.warmWebView stopLoading];
        [self.warmWebView.configuration.userContentController removeScriptMessageHandlerForName:@"pageyExcerptSel"];
        self.warmWebView = nil;
    }
    self.warmupScheduled = NO;
    for (PageyWebTabEntry *entry in [self.entries allValues]) {
        [self detachEntryWebView:entry];
    }
    [self.entries removeAllObjects];
    self.lastFocusedTabId = nil;
    self.excerptMenuSpec = nil;

    NSArray<PageyPopupPanel *> *panelsCopy = [[self.popupPanels copy] autorelease];
    for (PageyPopupPanel *panel in panelsCopy) {
        panel.delegate = nil;
        panel.popupWebView.UIDelegate = nil;
        panel.popupWebView.navigationDelegate = nil;
        [panel.popupWebView removeFromSuperview];
        panel.popupWebView = nil;
        [panel close];
    }
    [self.popupPanels removeAllObjects];
    [self.downloadTabIds removeAllObjects];
    [self.downloadPaths removeAllObjects];

    [self.container removeFromSuperview];
    self.container = nil;
    self.window = nil;
}

#pragma mark - KVO

- (void)emitStateForEntry:(PageyWebTabEntry *)entry force:(BOOL)force {
    if (entry == nil || entry.webView == nil || self.window == nil) {
        return;
    }
    NSString *tabId = entry.tabId;
    if (tabId == nil || tabId.length == 0) {
        return;
    }
    entry.stateEmitScheduled = NO;
    entry.stateEmitUrgent = NO;

    PageyChildWebView *wv = entry.webView;
    NSString *u = wv.URL.absoluteString ?: @"";
    NSString *t = wv.title ?: @"";
    BOOL loading = wv.loading && !entry.mainFrameFinished;
    if (!entry.hasCommittedNavigation && !loading && u.length > 0) {
        entry.hasCommittedNavigation = YES;
        [wv setValue:@YES forKey:@"drawsBackground"];
    }
    NSInteger progressStep = loading ? (NSInteger)llround(wv.estimatedProgress * 20.0) : 0;
    BOOL canBack = wv.canGoBack;
    BOOL canFwd = wv.canGoForward;
    BOOL committed = entry.hasCommittedNavigation;

    if (!force &&
        entry.lastEmittedProgressStep >= 0 &&
        [(entry.lastEmittedURL ?: @"") isEqualToString:u] &&
        [(entry.lastEmittedTitle ?: @"") isEqualToString:t] &&
        entry.lastEmittedLoading == loading &&
        entry.lastEmittedProgressStep == progressStep &&
        entry.lastEmittedCanGoBack == canBack &&
        entry.lastEmittedCanGoForward == canFwd &&
        entry.lastEmittedCommitted == committed) {
        return;
    }

    entry.lastEmittedURL = u;
    entry.lastEmittedTitle = t;
    entry.lastEmittedLoading = loading;
    entry.lastEmittedProgressStep = progressStep;
    entry.lastEmittedCanGoBack = canBack;
    entry.lastEmittedCanGoForward = canFwd;
    entry.lastEmittedCommitted = committed;

    [self emitEvent:@{
        @"type": @"state",
        @"tabId": tabId,
        @"url": u,
        @"title": t,
        @"loading": @(loading),
        @"progress": @(loading ? (double)progressStep / 20.0 : 0.0),
        @"canGoBack": @(canBack),
        @"canGoForward": @(canFwd),
        @"committed": @(committed),
    }];
}

- (void)emitStateNowForTabId:(NSString *)tabId {
    if (tabId == nil || tabId.length == 0 || self.window == nil || self.entries == nil) {
        return;
    }
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil || entry.webView == nil) {
        return;
    }
    [self emitStateForEntry:entry force:YES];
}

- (void)flushStateForTabId:(NSString *)tabId {
    if (tabId == nil || tabId.length == 0 || self.window == nil || self.entries == nil) {
        return;
    }
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil || entry.webView == nil) {
        return;
    }
    if (!entry.stateEmitScheduled) {
        return;
    }
    [self emitStateForEntry:entry force:NO];
}

- (void)scheduleStateEmitForTabId:(NSString *)tabId urgent:(BOOL)urgent {
    if (tabId == nil || tabId.length == 0 || self.window == nil) return;
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil) return;

    NSWindow *win = self.window;
    if (entry.stateEmitScheduled) {
        if (!urgent || entry.stateEmitUrgent) {
            return;
        }
        entry.stateEmitUrgent = YES;
        NSString *tid = [[tabId copy] autorelease];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(25 * NSEC_PER_MSEC)),
                       dispatch_get_main_queue(), ^{
            @autoreleasepool {
                PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
                [mgr flushStateForTabId:tid];
            }
        });
        return;
    }

    entry.stateEmitScheduled = YES;
    entry.stateEmitUrgent = urgent;
    int64_t delayMs = urgent ? 25 : 90;
    NSString *tid = [[tabId copy] autorelease];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delayMs * NSEC_PER_MSEC),
                   dispatch_get_main_queue(), ^{
        @autoreleasepool {
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr flushStateForTabId:tid];
        }
    });
}

- (void)observeValueForKeyPath:(NSString *)keyPath
                      ofObject:(id)object
                        change:(NSDictionary<NSKeyValueChangeKey, id> *)change
                       context:(void *)context {
    (void)change;
    if (context != kPageyKVOContext) {
        [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
        return;
    }
    if (![object isKindOfClass:[PageyChildWebView class]]) {
        return;
    }
    PageyChildWebView *wv = (PageyChildWebView *)object;
    NSString *tabId = wv.pageyTabId;
    if (tabId == nil || tabId.length == 0) {
        return;
    }

    NSString *u = wv.URL.absoluteString ?: @"";
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry != nil && u.length > 0) {
        entry.url = u;
    }
    BOOL isProgressOnly = [keyPath isEqualToString:@"estimatedProgress"];
    [self scheduleStateEmitForTabId:tabId urgent:!isProgressOnly];
}

#pragma mark - WKUIDelegate

- (BOOL)isAuthOrPopupRequest:(NSURL *)url features:(WKWindowFeatures *)windowFeatures {
    if (windowFeatures.width != nil || windowFeatures.height != nil) {
        return YES;
    }
    if (url == nil || url.absoluteString.length == 0) {
        return YES;
    }
    NSString *scheme = url.scheme.lowercaseString ?: @"";
    if ([scheme isEqualToString:@"about"]) {
        return YES;
    }
    NSString *host = url.host.lowercaseString ?: @"";
    if (host.length == 0) {
        return NO;
    }
    if ([host isEqualToString:@"open.weixin.qq.com"]) {
        return YES;
    }
    NSArray<NSString *> *exactTokens = @[@"auth", @"login", @"passport", @"oauth", @"account", @"accounts", @"sso"];
    for (NSString *part in [host componentsSeparatedByString:@"."]) {
        if ([exactTokens containsObject:part]) {
            return YES;
        }
    }
    for (NSString *kw in @[@"oauth", @"login", @"passport", @"sso"]) {
        if ([host containsString:kw]) {
            return YES;
        }
    }
    return NO;
}

- (WKWebView *)webView:(WKWebView *)webView
createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
   forNavigationAction:(WKNavigationAction *)navigationAction
        windowFeatures:(WKWindowFeatures *)windowFeatures {
    NSURL *url = navigationAction.request.URL;
    NSString *scheme = url.scheme.lowercaseString ?: @"";

    if ([self isAuthOrPopupRequest:url features:windowFeatures]) {
        CGFloat w = windowFeatures.width != nil ? fmax(420.0, [windowFeatures.width doubleValue]) : 520.0;
        CGFloat h = windowFeatures.height != nil ? fmax(360.0, [windowFeatures.height doubleValue]) : 640.0;

        WKWebView *popupWV = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, w, h)
                                                configuration:configuration];
        popupWV.customUserAgent = pageySafariUserAgent();
        popupWV.UIDelegate = self;
        popupWV.navigationDelegate = self;

        PageyPopupPanel *panel = [[PageyPopupPanel alloc]
            initWithContentRect:NSMakeRect(0, 0, w, h)
                      styleMask:(NSWindowStyleMaskTitled |
                                 NSWindowStyleMaskClosable |
                                 NSWindowStyleMaskResizable)
                        backing:NSBackingStoreBuffered
                          defer:NO];
        panel.releasedWhenClosed = NO;
        panel.title = @"登录 / 授权";
        panel.popupWebView = popupWV;
        panel.manager = self;
        panel.delegate = self;

        popupWV.frame = panel.contentView.bounds;
        popupWV.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [panel.contentView addSubview:popupWV];

        if (self.window != nil) {
            NSRect wf = self.window.frame;
            NSRect pf = panel.frame;
            CGFloat px = wf.origin.x + (wf.size.width - pf.size.width) * 0.5;
            CGFloat py = wf.origin.y + (wf.size.height - pf.size.height) * 0.5;
            [panel setFrameOrigin:NSMakePoint(px, py)];
        } else {
            [panel center];
        }

        [self.popupPanels addObject:panel];
        [panel makeKeyAndOrderFront:nil];
        [panel release];
        return [popupWV autorelease];
    }

    if (([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"]) &&
        url.absoluteString.length > 0) {
        NSString *tabId = @"";
        if ([webView isKindOfClass:[PageyChildWebView class]]) {
            tabId = ((PageyChildWebView *)webView).pageyTabId ?: @"";
        }
        [self emitEvent:@{
            @"type": @"new-tab",
            @"tabId": tabId,
            @"url": url.absoluteString,
        }];
    }
    return nil;
}

- (void)webViewDidClose:(WKWebView *)webView {
    NSArray<PageyPopupPanel *> *panelsCopy = [[self.popupPanels copy] autorelease];
    for (PageyPopupPanel *panel in panelsCopy) {
        if (panel.popupWebView == webView) {
            [panel close];
            return;
        }
    }
}

- (void)windowWillClose:(NSNotification *)notification {
    if (![notification.object isKindOfClass:[PageyPopupPanel class]]) {
        return;
    }
    PageyPopupPanel *panel = (PageyPopupPanel *)notification.object;
    panel.delegate = nil;
    panel.popupWebView.UIDelegate = nil;
    panel.popupWebView.navigationDelegate = nil;
    [panel.popupWebView removeFromSuperview];
    panel.popupWebView = nil;
    [self.popupPanels removeObject:panel];
}

- (void)webView:(WKWebView *)webView
runJavaScriptAlertPanelWithMessage:(NSString *)message
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(void))completionHandler {
    (void)webView;
    (void)frame;
    NSAlert *alert = [[[NSAlert alloc] init] autorelease];
    alert.messageText = message ?: @"";
    [alert addButtonWithTitle:@"确定"];
    [alert runModal];
    if (completionHandler) {
        completionHandler();
    }
}

- (void)webView:(WKWebView *)webView
runJavaScriptConfirmPanelWithMessage:(NSString *)message
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(BOOL result))completionHandler {
    (void)webView;
    (void)frame;
    NSAlert *alert = [[[NSAlert alloc] init] autorelease];
    alert.messageText = message ?: @"";
    [alert addButtonWithTitle:@"确定"];
    [alert addButtonWithTitle:@"取消"];
    NSModalResponse res = [alert runModal];
    if (completionHandler) {
        completionHandler(res == NSAlertFirstButtonReturn);
    }
}

- (void)webView:(WKWebView *)webView
runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
    defaultText:(NSString *)defaultText
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(NSString * _Nullable result))completionHandler {
    (void)webView;
    (void)frame;
    NSAlert *alert = [[[NSAlert alloc] init] autorelease];
    alert.messageText = prompt ?: @"";
    NSTextField *input = [[[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 260, 24)] autorelease];
    input.stringValue = defaultText ?: @"";
    alert.accessoryView = input;
    [alert addButtonWithTitle:@"确定"];
    [alert addButtonWithTitle:@"取消"];
    NSModalResponse res = [alert runModal];
    if (completionHandler) {
        completionHandler(res == NSAlertFirstButtonReturn ? input.stringValue : nil);
    }
}

- (void)webView:(WKWebView *)webView
runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(NSArray<NSURL *> * _Nullable URLs))completionHandler {
    (void)frame;
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = parameters.allowsDirectories;
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    NSWindow *hostWin = webView.window ?: self.window;
    if (hostWin != nil) {
        [panel beginSheetModalForWindow:hostWin completionHandler:^(NSModalResponse result) {
            if (completionHandler) {
                completionHandler(result == NSModalResponseOK ? panel.URLs : nil);
            }
        }];
    } else {
        NSModalResponse result = [panel runModal];
        if (completionHandler) {
            completionHandler(result == NSModalResponseOK ? panel.URLs : nil);
        }
    }
}

#pragma mark - WKNavigationDelegate

- (void)webView:(WKWebView *)webView
decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    (void)webView;
    NSURL *url = navigationAction.request.URL;
    NSString *scheme = url.scheme.lowercaseString ?: @"";

    if (scheme.length == 0 ||
        [scheme isEqualToString:@"http"] ||
        [scheme isEqualToString:@"https"] ||
        [scheme isEqualToString:@"about"] ||
        [scheme isEqualToString:@"blob"] ||
        [scheme isEqualToString:@"data"]) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }

    if ([scheme isEqualToString:@"mailto"]) {
        if (url != nil) {
            [[NSWorkspace sharedWorkspace] openURL:url];
        }
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }

    // Cancel desktop-client custom URL schemes (ksoqing, dingtalk, lark, feishu, weixin, wxwork, etc.) silently.
    decisionHandler(WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView
decidePolicyForNavigationResponse:(WKNavigationResponse *)navigationResponse
decisionHandler:(void (^)(WKNavigationResponsePolicy))decisionHandler {
    (void)webView;
    if (!navigationResponse.canShowMIMEType) {
        decisionHandler(WKNavigationResponsePolicyDownload);
        return;
    }
    if ([navigationResponse.response isKindOfClass:[NSHTTPURLResponse class]]) {
        NSHTTPURLResponse *httpResp = (NSHTTPURLResponse *)navigationResponse.response;
        NSString *cd = [httpResp valueForHTTPHeaderField:@"Content-Disposition"];
        if (cd != nil) {
            NSString *trimmed = [cd stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].lowercaseString;
            if ([trimmed hasPrefix:@"attachment"]) {
                decisionHandler(WKNavigationResponsePolicyDownload);
                return;
            }
        }
    }
    decisionHandler(WKNavigationResponsePolicyAllow);
}

- (void)registerDownload:(WKDownload *)download forWebView:(WKWebView *)webView {
    if (download == nil) return;
    download.delegate = self;
    NSString *tabId = @"";
    if ([webView isKindOfClass:[PageyChildWebView class]]) {
        tabId = ((PageyChildWebView *)webView).pageyTabId ?: @"";
    }
    if (tabId.length > 0) {
        self.downloadTabIds[[NSValue valueWithPointer:download]] = tabId;
    }
}

- (void)webView:(WKWebView *)webView
navigationAction:(WKNavigationAction *)navigationAction
didBecomeDownload:(WKDownload *)download {
    (void)navigationAction;
    [self registerDownload:download forWebView:webView];
}

- (void)webView:(WKWebView *)webView
navigationResponse:(WKNavigationResponse *)navigationResponse
didBecomeDownload:(WKDownload *)download {
    (void)navigationResponse;
    [self registerDownload:download forWebView:webView];
}

- (PageyWebTabEntry *)entryForChildWebView:(WKWebView *)webView {
    if (![webView isKindOfClass:[PageyChildWebView class]]) {
        return nil;
    }
    PageyChildWebView *cwv = (PageyChildWebView *)webView;
    NSString *tabId = cwv.pageyTabId;
    if (tabId == nil || tabId.length == 0) {
        return nil;
    }
    PageyWebTabEntry *entry = self.entries[tabId];
    if (entry == nil || entry.webView != cwv) {
        return nil;
    }
    return entry;
}

- (void)webView:(WKWebView *)webView
didStartProvisionalNavigation:(WKNavigation *)navigation {
    (void)navigation;
    PageyWebTabEntry *entry = [self entryForChildWebView:webView];
    if (entry == nil) return;
    entry.mainFrameFinished = NO;
    NSString *u = webView.URL.absoluteString;
    if (u != nil && u.length > 0) {
        entry.url = u;
    }
    [self emitStateNowForTabId:entry.tabId];
}

- (void)webView:(WKWebView *)webView
didCommitNavigation:(WKNavigation *)navigation {
    (void)navigation;
    PageyWebTabEntry *entry = [self entryForChildWebView:webView];
    if (entry == nil) return;
    entry.hasCommittedNavigation = YES;
    [webView setValue:@YES forKey:@"drawsBackground"];
    NSString *u = webView.URL.absoluteString;
    if (u != nil && u.length > 0) {
        entry.url = u;
    }
    [self emitStateNowForTabId:entry.tabId];
}

- (void)webView:(WKWebView *)webView
didFinishNavigation:(WKNavigation *)navigation {
    (void)navigation;
    PageyWebTabEntry *entry = [self entryForChildWebView:webView];
    if (entry == nil) return;
    entry.mainFrameFinished = YES;
    entry.hasCommittedNavigation = YES;
    [webView setValue:@YES forKey:@"drawsBackground"];
    NSString *u = webView.URL.absoluteString;
    if (u != nil && u.length > 0) {
        entry.url = u;
    }
    [self emitStateNowForTabId:entry.tabId];
}

- (void)handleNavigationFailureForWebView:(WKWebView *)webView error:(NSError *)error {
    if (![webView isKindOfClass:[PageyChildWebView class]]) return;
    PageyChildWebView *cwv = (PageyChildWebView *)webView;
    NSString *tabId = cwv.pageyTabId;
    PageyWebTabEntry *entry = (tabId.length > 0) ? self.entries[tabId] : nil;

    if (error.code == NSURLErrorCancelled) {
        if (!cwv.loading) {
            if (entry != nil && entry.webView == cwv) {
                entry.hasCommittedNavigation = YES;
                entry.mainFrameFinished = YES;
            }
            [cwv setValue:@YES forKey:@"drawsBackground"];
            if (tabId.length > 0) {
                [self emitStateNowForTabId:tabId];
            }
        }
        return;
    }

    if (entry != nil && entry.webView == cwv) {
        entry.hasCommittedNavigation = YES;
        entry.mainFrameFinished = YES;
    }
    [cwv setValue:@YES forKey:@"drawsBackground"];
    if (tabId.length == 0) return;
    [self emitStateNowForTabId:tabId];
    [self emitEvent:@{
        @"type": @"load-error",
        @"tabId": tabId,
        @"message": error.localizedDescription ?: @"加载失败",
        @"code": @(error.code),
    }];
}

- (void)webView:(WKWebView *)webView
didFailProvisionalNavigation:(WKNavigation *)navigation
      withError:(NSError *)error {
    (void)navigation;
    [self handleNavigationFailureForWebView:webView error:error];
}

- (void)webView:(WKWebView *)webView
didFailNavigation:(WKNavigation *)navigation
      withError:(NSError *)error {
    (void)navigation;
    [self handleNavigationFailureForWebView:webView error:error];
}

#pragma mark - WKDownloadDelegate

- (void)download:(WKDownload *)download
decideDestinationUsingResponse:(NSURLResponse *)response
suggestedFilename:(NSString *)suggestedFilename
completionHandler:(void (^)(NSURL * _Nullable destination))completionHandler {
    (void)response;
    NSString *downloadsDir = NSSearchPathForDirectoriesInDomains(NSDownloadsDirectory, NSUserDomainMask, YES).firstObject;
    if (downloadsDir == nil || downloadsDir.length == 0) {
        downloadsDir = [NSHomeDirectory() stringByAppendingPathComponent:@"Downloads"];
    }
    NSFileManager *fm = [NSFileManager defaultManager];
    [fm createDirectoryAtPath:downloadsDir withIntermediateDirectories:YES attributes:nil error:nil];

    NSString *safeName = suggestedFilename.lastPathComponent;
    if (safeName == nil || safeName.length == 0 || [safeName isEqualToString:@"."] || [safeName isEqualToString:@".."]) {
        safeName = @"download";
    }

    NSString *base = [safeName stringByDeletingPathExtension];
    NSString *ext = [safeName pathExtension];
    NSString *destPath = [downloadsDir stringByAppendingPathComponent:safeName];
    NSUInteger idx = 2;
    while ([fm fileExistsAtPath:destPath]) {
        NSString *numbered = ext.length > 0
            ? [NSString stringWithFormat:@"%@ (%lu).%@", base, (unsigned long)idx, ext]
            : [NSString stringWithFormat:@"%@ (%lu)", base, (unsigned long)idx];
        destPath = [downloadsDir stringByAppendingPathComponent:numbered];
        idx += 1;
    }

    self.downloadPaths[[NSValue valueWithPointer:download]] = destPath;
    if (completionHandler) {
        completionHandler([NSURL fileURLWithPath:destPath]);
    }
}

- (void)downloadDidFinish:(WKDownload *)download {
    NSValue *key = [NSValue valueWithPointer:download];
    NSString *tabId = [[self.downloadTabIds[key] retain] autorelease] ?: @"";
    NSString *path = [[self.downloadPaths[key] retain] autorelease] ?: @"";
    [self.downloadTabIds removeObjectForKey:key];
    [self.downloadPaths removeObjectForKey:key];

    [self emitEvent:@{
        @"type": @"download-finished",
        @"tabId": tabId,
        @"path": path,
        @"filename": path.lastPathComponent ?: @"",
    }];
}

- (void)download:(WKDownload *)download
didFailWithError:(NSError *)error
      resumeData:(NSData *)resumeData {
    (void)error;
    (void)resumeData;
    NSValue *key = [NSValue valueWithPointer:download];
    [self.downloadTabIds removeObjectForKey:key];
    [self.downloadPaths removeObjectForKey:key];
}

#pragma mark - Excerpt Selection & Context Menu

- (void)handleExcerptScriptMessage:(WKScriptMessage *)message {
    if (message == nil) return;
    if (![message.webView isKindOfClass:[PageyChildWebView class]]) return;
    PageyChildWebView *wv = (PageyChildWebView *)message.webView;
    if (![message.body isKindOfClass:[NSDictionary class]]) return;

    NSDictionary *body = (NSDictionary *)message.body;
    BOOL hasSelection = [body[@"hasSelection"] respondsToSelector:@selector(boolValue)]
        ? [body[@"hasSelection"] boolValue]
        : NO;
    BOOL isTop = [body[@"isTop"] respondsToSelector:@selector(boolValue)]
        ? [body[@"isTop"] boolValue]
        : NO;
    NSString *frameURL = [body[@"frameUrl"] isKindOfClass:[NSString class]] ? body[@"frameUrl"] : @"";
    NSString *text = [body[@"text"] isKindOfClass:[NSString class]] ? body[@"text"] : @"";
    NSString *html = [body[@"html"] isKindOfClass:[NSString class]] ? body[@"html"] : @"";

    if (hasSelection && text.length > 0) {
        wv.lastSelectionText = text;
        wv.lastSelectionHTML = html;
        wv.lastSelectionFrameURL = frameURL;
        wv.lastSelectionTime = CFAbsoluteTimeGetCurrent();
    } else if (isTop) {
        wv.lastSelectionText = nil;
        wv.lastSelectionHTML = nil;
        wv.lastSelectionFrameURL = nil;
        wv.lastSelectionTime = 0;
    } else if (frameURL.length > 0 && [wv.lastSelectionFrameURL isEqualToString:frameURL]) {
        wv.lastSelectionText = nil;
        wv.lastSelectionHTML = nil;
        wv.lastSelectionFrameURL = nil;
        wv.lastSelectionTime = 0;
    }
}

- (NSMenuItem *)makeExcerptActionItemWithTitle:(NSString *)title
                                        source:(NSString *)sourceTabId
                                        action:(NSString *)actionStr
                                   tabTargetId:(NSString *)tabTargetId
                                          path:(NSString *)path
                                       docKind:(NSString *)docKind {
    NSMenuItem *mi = [[[NSMenuItem alloc] initWithTitle:title
                                                 action:@selector(handleExcerptMenuItem:)
                                          keyEquivalent:@""] autorelease];
    mi.target = self;
    mi.representedObject = @{
        @"sourceTabId": sourceTabId ?: @"",
        @"action": actionStr ?: @"",
        @"tabTargetId": tabTargetId ?: @"",
        @"path": path ?: @"",
        @"docKind": docKind ?: @"",
    };
    return mi;
}

- (NSMenuItem *)buildExcerptMenuItemForTabId:(NSString *)tabId {
    NSMenuItem *rootItem = [[[NSMenuItem alloc] initWithTitle:@"摘抄到"
                                                       action:nil
                                                keyEquivalent:@""] autorelease];
    NSMenu *submenu = [[[NSMenu alloc] initWithTitle:@"摘抄到"] autorelease];

    NSDictionary *spec = [self.excerptMenuSpec isKindOfClass:[NSDictionary class]] ? self.excerptMenuSpec : nil;
    NSArray *rawItems = [spec[@"items"] isKindOfClass:[NSArray class]] ? spec[@"items"] : nil;
    NSString *srcTabId = tabId ?: @"";

    if (rawItems.count > 0) {
        NSString *prevSection = nil;
        for (id obj in rawItems) {
            if (![obj isKindOfClass:[NSDictionary class]]) continue;
            NSDictionary *itemSpec = (NSDictionary *)obj;
            NSString *actionStr = [itemSpec[@"action"] isKindOfClass:[NSString class]] ? itemSpec[@"action"] : @"";
            NSString *label = [itemSpec[@"label"] isKindOfClass:[NSString class]] ? itemSpec[@"label"] : @"";
            if (actionStr.length == 0 || label.length == 0) continue;

            NSString *badge = [itemSpec[@"badge"] isKindOfClass:[NSString class]] ? itemSpec[@"badge"] : @"";
            NSString *section = [itemSpec[@"section"] isKindOfClass:[NSString class]] ? itemSpec[@"section"] : @"";
            NSString *tabTargetId = [itemSpec[@"tabId"] isKindOfClass:[NSString class]] ? itemSpec[@"tabId"] : @"";
            NSString *path = [itemSpec[@"path"] isKindOfClass:[NSString class]] ? itemSpec[@"path"] : @"";
            NSString *docKind = [itemSpec[@"docKind"] isKindOfClass:[NSString class]] ? itemSpec[@"docKind"] : @"";

            if (prevSection != nil && section.length > 0 && ![section isEqualToString:prevSection]) {
                if (submenu.numberOfItems > 0 && ![submenu.itemArray.lastObject isSeparatorItem]) {
                    [submenu addItem:[NSMenuItem separatorItem]];
                }
            }
            if (section.length > 0) {
                prevSection = section;
            }

            NSString *title = (badge.length > 0)
                ? [NSString stringWithFormat:@"%@（%@）", label, badge]
                : label;
            [submenu addItem:[self makeExcerptActionItemWithTitle:title
                                                           source:srcTabId
                                                           action:actionStr
                                                      tabTargetId:tabTargetId
                                                             path:path
                                                          docKind:docKind]];
        }
    }

    if (submenu.numberOfItems == 0) {
        [submenu addItem:[self makeExcerptActionItemWithTitle:@"新建 Markdown 并写入"
                                                       source:srcTabId
                                                       action:@"new-md"
                                                  tabTargetId:@""
                                                         path:@""
                                                      docKind:@"md"]];
        [submenu addItem:[self makeExcerptActionItemWithTitle:@"更多目标…"
                                                       source:srcTabId
                                                       action:@"picker"
                                                  tabTargetId:@""
                                                         path:@""
                                                      docKind:@""]];
    }

    [submenu addItem:[NSMenuItem separatorItem]];
    BOOL plainText = [spec[@"plainText"] respondsToSelector:@selector(boolValue)]
        ? [spec[@"plainText"] boolValue]
        : NO;
    NSMenuItem *toggleItem = [self makeExcerptActionItemWithTitle:@"附带来源出处"
                                                           source:srcTabId
                                                           action:@"toggle-plain"
                                                      tabTargetId:@""
                                                             path:@""
                                                          docKind:@""];
    toggleItem.state = plainText ? NSControlStateValueOff : NSControlStateValueOn;
    [submenu addItem:toggleItem];

    rootItem.submenu = submenu;
    return rootItem;
}

- (void)handleExcerptMenuItem:(NSMenuItem *)sender {
    if (![sender.representedObject isKindOfClass:[NSDictionary class]]) return;
    NSDictionary *rep = (NSDictionary *)sender.representedObject;
    NSString *sourceTabId = [rep[@"sourceTabId"] isKindOfClass:[NSString class]] ? rep[@"sourceTabId"] : @"";
    NSString *action = [rep[@"action"] isKindOfClass:[NSString class]] ? rep[@"action"] : @"";
    if (sourceTabId.length == 0 || action.length == 0) return;

    if ([action isEqualToString:@"toggle-plain"]) {
        [self emitEvent:@{
            @"type": @"excerpt-toggle-plain",
            @"tabId": sourceTabId,
        }];
        return;
    }

    NSString *tabTargetId = [rep[@"tabTargetId"] isKindOfClass:[NSString class]] ? rep[@"tabTargetId"] : @"";
    NSString *path = [rep[@"path"] isKindOfClass:[NSString class]] ? rep[@"path"] : @"";

    PageyWebTabEntry *entry = self.entries[sourceTabId];
    PageyChildWebView *wv = entry ? entry.webView : nil;
    if (wv == nil) {
        [self emitEvent:@{
            @"type": @"excerpt",
            @"tabId": sourceTabId,
            @"action": action,
            @"tabTargetId": tabTargetId,
            @"path": path,
            @"text": @"",
            @"html": @"",
            @"url": entry.url ?: @"",
            @"title": @"",
        }];
        return;
    }

    NSString *srcCopy = [[sourceTabId copy] autorelease];
    NSString *actCopy = [[action copy] autorelease];
    NSString *targetCopy = [[tabTargetId copy] autorelease];
    NSString *pathCopy = [[path copy] autorelease];
    NSWindow *win = self.window;

    [wv evaluateJavaScript:kPageyCaptureSelectionJS completionHandler:^(id result, NSError *err) {
        (void)err;
        @autoreleasepool {
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            if (mgr == nil) return;

            NSString *text = @"";
            NSString *html = @"";
            NSString *pageURL = @"";
            NSString *pageTitle = @"";
            if ([result isKindOfClass:[NSDictionary class]]) {
                NSDictionary *d = (NSDictionary *)result;
                if ([d[@"text"] isKindOfClass:[NSString class]]) text = d[@"text"];
                if ([d[@"html"] isKindOfClass:[NSString class]]) html = d[@"html"];
                if ([d[@"url"] isKindOfClass:[NSString class]]) pageURL = d[@"url"];
                if ([d[@"title"] isKindOfClass:[NSString class]]) pageTitle = d[@"title"];
            }
            if (text.length == 0 && wv.lastSelectionText.length > 0) {
                text = wv.lastSelectionText;
                html = wv.lastSelectionHTML ?: @"";
            }
            if (pageURL.length == 0) {
                pageURL = wv.URL.absoluteString ?: @"";
            }
            if (pageTitle.length == 0) {
                pageTitle = wv.title ?: @"";
            }

            [mgr emitEvent:@{
                @"type": @"excerpt",
                @"tabId": srcCopy,
                @"action": actCopy,
                @"tabTargetId": targetCopy,
                @"path": pathCopy,
                @"text": text ?: @"",
                @"html": html ?: @"",
                @"url": pageURL ?: @"",
                @"title": pageTitle ?: @"",
            }];
        }
    }];
}

@end

#pragma mark - C Bridge Functions

static NSString *pageyCopyNSString(const char *cstr) {
    if (cstr == NULL) return nil;
    NSString *s = [NSString stringWithUTF8String:cstr];
    return s != nil ? [s copy] : nil;
}

static void pageyRunOnMainAsync(void (^block)(void)) {
    if ([NSThread isMainThread]) {
        @autoreleasepool {
            block();
        }
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                block();
            }
        });
    }
}

void GOfficeWebTabOpen(void *nsWindow, const char *tabId, const char *url, int hasBounds, double x, double y, double w, double h, int visible) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        NSString *u = pageyCopyNSString(url);
        BOOL hb = (hasBounds != 0);
        NSRect frame = NSMakeRect(x, y, fmax(0.0, w), fmax(0.0, h));
        BOOL vis = (visible != 0);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:YES];
            [mgr openTab:tid url:u hasBounds:hb frame:frame visible:vis];
        });
        [tid release];
        [u release];
    }
}

void GOfficeWebTabWarmup(void *nsWindow) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:YES];
            [mgr scheduleWarmupAfterSeconds:0.8];
        });
    }
}

void GOfficeWebTabSetBounds(void *nsWindow, const char *tabId, double x, double y, double w, double h, int visible) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        NSRect frame = NSMakeRect(x, y, fmax(0.0, w), fmax(0.0, h));
        BOOL vis = (visible != 0);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:YES];
            [mgr setBoundsForTab:tid frame:frame visible:vis];
        });
        [tid release];
    }
}

void GOfficeWebTabNavigate(void *nsWindow, const char *tabId, const char *url) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        NSString *u = pageyCopyNSString(url);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:YES];
            [mgr navigateTab:tid url:u];
        });
        [tid release];
        [u release];
    }
}

void GOfficeWebTabGoBack(void *nsWindow, const char *tabId) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr goBackTab:tid];
        });
        [tid release];
    }
}

void GOfficeWebTabGoForward(void *nsWindow, const char *tabId) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr goForwardTab:tid];
        });
        [tid release];
    }
}

void GOfficeWebTabReload(void *nsWindow, const char *tabId) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr reloadTab:tid];
        });
        [tid release];
    }
}

void GOfficeWebTabStop(void *nsWindow, const char *tabId) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr stopTab:tid];
        });
        [tid release];
    }
}

void GOfficeWebTabSetZoom(void *nsWindow, const char *tabId, double zoom) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr setZoomForTab:tid zoom:zoom];
        });
        [tid release];
    }
}

void GOfficeWebTabFind(void *nsWindow, const char *tabId, const char *query, int backwards) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        NSString *q = pageyCopyNSString(query);
        BOOL back = (backwards != 0);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr findInTab:tid query:q backwards:back];
        });
        [tid release];
        [q release];
    }
}

void GOfficeWebTabClearFind(void *nsWindow, const char *tabId) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr clearFindInTab:tid];
        });
        [tid release];
    }
}

void GOfficeWebTabFocus(void *nsWindow, const char *tabId) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr focusTab:tid];
        });
        [tid release];
    }
}

void GOfficeWebTabClose(void *nsWindow, const char *tabId) {
    if (nsWindow == NULL || tabId == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            [mgr closeTab:tid];
        });
        [tid release];
    }
}

char *GOfficeWebTabSetSuspended(void *nsWindow, int suspended) {
    if (nsWindow == NULL) {
        return strdup("{}");
    }
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        if ([NSThread isMainThread]) {
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
            if (mgr != nil) {
                [mgr setSuspendedImmediate:(suspended != 0)];
            }
            return strdup("{}");
        }

        if (suspended == 0) {
            dispatch_async(dispatch_get_main_queue(), ^{
                @autoreleasepool {
                    PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
                    if (mgr != nil) {
                        [mgr setSuspendedImmediate:NO];
                    }
                }
            });
            return strdup("{}");
        }

        PageySnapshotCollector *collector = [[PageySnapshotCollector alloc] init];
        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
                if (mgr == nil) {
                    dispatch_semaphore_signal(collector.sem);
                    return;
                }
                mgr.suspended = YES;
                NSMutableArray<PageyWebTabEntry *> *visibleEntries = [NSMutableArray array];
                for (PageyWebTabEntry *entry in mgr.entries.allValues) {
                    if (entry.logicalVisible && entry.webView != nil && !entry.webView.hidden) {
                        [visibleEntries addObject:entry];
                    }
                }
                if (visibleEntries.count == 0) {
                    dispatch_semaphore_signal(collector.sem);
                    return;
                }
                [collector.lock lock];
                collector.remaining = (NSInteger)visibleEntries.count;
                [collector.lock unlock];
                for (PageyWebTabEntry *entry in visibleEntries) {
                    PageyChildWebView *wv = entry.webView;
                    NSString *tabId = [[entry.tabId copy] autorelease];
                    CGFloat scale = (wv.window != nil && wv.window.backingScaleFactor > 1.0)
                        ? wv.window.backingScaleFactor
                        : 2.0;
                    WKSnapshotConfiguration *snapCfg = [[[WKSnapshotConfiguration alloc] init] autorelease];
                    snapCfg.afterScreenUpdates = NO;
                    if (wv.bounds.size.width > 1.0) {
                        snapCfg.snapshotWidth = @(wv.bounds.size.width);
                    }
                    [wv takeSnapshotWithConfiguration:snapCfg completionHandler:^(NSImage *img, NSError *err) {
                        (void)err;
                        @autoreleasepool {
                            if (mgr.suspended && wv.superview != nil) {
                                wv.hidden = YES;
                            }
                            if (img == nil) {
                                BOOL done = NO;
                                [collector.lock lock];
                                collector.remaining -= 1;
                                done = (collector.remaining <= 0);
                                [collector.lock unlock];
                                if (done) {
                                    dispatch_semaphore_signal(collector.sem);
                                }
                                return;
                            }
                            NSRect proposed = NSMakeRect(0, 0, img.size.width, img.size.height);
                            NSAffineTransform *xform = [NSAffineTransform transform];
                            [xform scaleBy:scale];
                            CGImageRef cgImg = [img CGImageForProposedRect:&proposed
                                                                   context:nil
                                                                     hints:@{ NSImageHintCTM: xform }];
                            if (cgImg == NULL) {
                                cgImg = [img CGImageForProposedRect:NULL context:nil hints:nil];
                            }
                            if (cgImg == NULL) {
                                BOOL done = NO;
                                [collector.lock lock];
                                collector.remaining -= 1;
                                done = (collector.remaining <= 0);
                                [collector.lock unlock];
                                if (done) {
                                    dispatch_semaphore_signal(collector.sem);
                                }
                                return;
                            }
                            CGImageRetain(cgImg);
                            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                                @autoreleasepool {
                                    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cgImg];
                                    CGImageRelease(cgImg);
                                    NSData *jpeg = rep ? [rep representationUsingType:NSBitmapImageFileTypeJPEG
                                                                           properties:@{NSImageCompressionFactor: @0.92}] : nil;
                                    [rep release];
                                    NSString *dataURL = nil;
                                    if (jpeg != nil && jpeg.length > 0 && tabId.length > 0) {
                                        NSString *b64 = [jpeg base64EncodedStringWithOptions:0];
                                        if (b64.length > 0) {
                                            dataURL = [@"data:image/jpeg;base64," stringByAppendingString:b64];
                                        }
                                    }
                                    BOOL done = NO;
                                    [collector.lock lock];
                                    if (dataURL != nil) {
                                        collector.snapshots[tabId] = dataURL;
                                    }
                                    collector.remaining -= 1;
                                    done = (collector.remaining <= 0);
                                    [collector.lock unlock];
                                    if (done) {
                                        dispatch_semaphore_signal(collector.sem);
                                    }
                                }
                            });
                        }
                    }];
                }
            }
        });

        long waitRes = dispatch_semaphore_wait(collector.sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(320 * NSEC_PER_MSEC)));
        if (waitRes != 0) {
            dispatch_async(dispatch_get_main_queue(), ^{
                @autoreleasepool {
                    PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
                    if (mgr != nil && mgr.suspended) {
                        [mgr setSuspendedImmediate:YES];
                    }
                }
            });
        }
        NSDictionary *snapCopy = nil;
        [collector.lock lock];
        snapCopy = [[collector.snapshots copy] autorelease];
        [collector.lock unlock];
        [collector release];

        if (snapCopy == nil || snapCopy.count == 0 || ![NSJSONSerialization isValidJSONObject:snapCopy]) {
            return strdup("{}");
        }
        NSError *jsonErr = nil;
        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:snapCopy options:0 error:&jsonErr];
        if (jsonData == nil || jsonErr != nil) {
            return strdup("{}");
        }
        NSString *jsonStr = [[[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding] autorelease];
        const char *utf8 = jsonStr.UTF8String;
        return utf8 ? strdup(utf8) : strdup("{}");
    }
}

void GOfficeWebTabDestroyAll(void *nsWindow) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        if ([NSThread isMainThread]) {
            [PageyWebTabManager destroyManagerForWindow:win];
        } else {
            dispatch_sync(dispatch_get_main_queue(), ^{
                @autoreleasepool {
                    [PageyWebTabManager destroyManagerForWindow:win];
                }
            });
        }
    }
}

void GOfficeWebTabSetExcerptMenu(void *nsWindow, const char *menuJSON) {
    if (nsWindow == NULL) return;
    @autoreleasepool {
        NSWindow *win = (NSWindow *)nsWindow;
        NSDictionary *parsed = nil;
        if (menuJSON != NULL && menuJSON[0] != '\0') {
            NSData *data = [NSData dataWithBytes:menuJSON length:strlen(menuJSON)];
            NSError *err = nil;
            id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
            if (err == nil && [obj isKindOfClass:[NSDictionary class]]) {
                parsed = (NSDictionary *)obj;
            }
        }
        NSDictionary *retainedSpec = [parsed copy];
        pageyRunOnMainAsync(^{
            PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:YES];
            if (mgr != nil) {
                mgr.excerptMenuSpec = retainedSpec;
            }
        });
        [retainedSpec release];
    }
}

char *GOfficeWebTabCaptureSelection(void *nsWindow, const char *tabId, int clipboardFallback) {
    if (nsWindow == NULL || tabId == NULL || tabId[0] == '\0') {
        return strdup("{}");
    }
    @autoreleasepool {
        if ([NSThread isMainThread]) {
            return strdup("{}");
        }
        NSWindow *win = (NSWindow *)nsWindow;
        NSString *tid = pageyCopyNSString(tabId);
        if (tid == nil || tid.length == 0) {
            [tid release];
            return strdup("{}");
        }
        BOOL useClipboard = (clipboardFallback != 0);
        PageySelectionCollector *collector = [[PageySelectionCollector alloc] init];

        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                PageyWebTabManager *mgr = [PageyWebTabManager managerForWindow:win create:NO];
                PageyWebTabEntry *entry = (mgr != nil) ? mgr.entries[tid] : nil;
                PageyChildWebView *wv = (entry != nil) ? entry.webView : nil;
                if (wv == nil) {
                    [collector finishWithText:@""
                                         html:@""
                                          url:(entry.url ?: @"")
                                        title:@""
                                fromClipboard:NO];
                    return;
                }

                [wv evaluateJavaScript:kPageyCaptureSelectionJS completionHandler:^(id result, NSError *err) {
                    (void)err;
                    @autoreleasepool {
                        NSString *text = @"";
                        NSString *html = @"";
                        NSString *pageURL = @"";
                        NSString *pageTitle = @"";
                        if ([result isKindOfClass:[NSDictionary class]]) {
                            NSDictionary *d = (NSDictionary *)result;
                            if ([d[@"text"] isKindOfClass:[NSString class]]) text = d[@"text"];
                            if ([d[@"html"] isKindOfClass:[NSString class]]) html = d[@"html"];
                            if ([d[@"url"] isKindOfClass:[NSString class]]) pageURL = d[@"url"];
                            if ([d[@"title"] isKindOfClass:[NSString class]]) pageTitle = d[@"title"];
                        }
                        if (pageURL.length == 0) {
                            pageURL = wv.URL.absoluteString ?: @"";
                        }
                        if (pageTitle.length == 0) {
                            pageTitle = wv.title ?: @"";
                        }

                        if (text.length > 0) {
                            [collector finishWithText:text
                                                 html:html
                                                  url:pageURL
                                                title:pageTitle
                                        fromClipboard:NO];
                            return;
                        }
                        if (wv.lastSelectionText.length > 0) {
                            [collector finishWithText:wv.lastSelectionText
                                                 html:(wv.lastSelectionHTML ?: @"")
                                                  url:pageURL
                                                title:pageTitle
                                        fromClipboard:NO];
                            return;
                        }
                        if (!useClipboard) {
                            [collector finishWithText:@""
                                                 html:@""
                                                  url:pageURL
                                                title:pageTitle
                                        fromClipboard:NO];
                            return;
                        }

                        NSPasteboard *pb = [NSPasteboard generalPasteboard];
                        NSInteger prevChange = pb.changeCount;
                        NSString *prevPlain = [[[pb stringForType:NSPasteboardTypeString] copy] autorelease];
                        NSString *urlCopy = [[pageURL copy] autorelease];
                        NSString *titleCopy = [[pageTitle copy] autorelease];

                        if (mgr.window != nil) {
                            [mgr.window makeFirstResponder:wv];
                        }
                        [NSApp sendAction:@selector(copy:) to:nil from:wv];

                        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(120 * NSEC_PER_MSEC)),
                                       dispatch_get_main_queue(), ^{
                            @autoreleasepool {
                                NSString *clipText = @"";
                                NSString *clipHTML = @"";
                                BOOL gotClip = NO;
                                if (pb.changeCount != prevChange) {
                                    NSString *s = [pb stringForType:NSPasteboardTypeString];
                                    NSString *h = [pb stringForType:NSPasteboardTypeHTML];
                                    if (s.length > 0) {
                                        clipText = s;
                                        clipHTML = h ?: @"";
                                        gotClip = YES;
                                    }
                                    [pb clearContents];
                                    if (prevPlain != nil) {
                                        [pb setString:prevPlain forType:NSPasteboardTypeString];
                                    }
                                }
                                [collector finishWithText:clipText
                                                     html:clipHTML
                                                      url:urlCopy
                                                    title:titleCopy
                                            fromClipboard:gotClip];
                            }
                        });
                    }
                }];
            }
        });

        dispatch_semaphore_wait(collector.sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(550 * NSEC_PER_MSEC)));

        NSDictionary *payload = nil;
        [collector.lock lock];
        payload = @{
            @"text": collector.text ?: @"",
            @"html": collector.html ?: @"",
            @"url": collector.url ?: @"",
            @"title": collector.title ?: @"",
            @"fromClipboard": @(collector.fromClipboard),
        };
        [collector.lock unlock];

        [collector release];
        [tid release];

        if (payload == nil || ![NSJSONSerialization isValidJSONObject:payload]) {
            return strdup("{}");
        }
        NSError *jsonErr = nil;
        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:payload options:0 error:&jsonErr];
        if (jsonData == nil || jsonErr != nil) {
            return strdup("{}");
        }
        NSString *jsonStr = [[[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding] autorelease];
        const char *utf8 = jsonStr.UTF8String;
        return utf8 ? strdup(utf8) : strdup("{}");
    }
}
