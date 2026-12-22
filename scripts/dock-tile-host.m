// Exercise the signed plug-in from the unmodified app, after the fixture has quit.
// No edits to the real Dock. The test tile observes display calls and view replacement.
#import <AppKit/AppKit.h>

@interface TestTile : NSObject
@property(nonatomic, strong) NSView *contentView;
@property(nonatomic) NSUInteger displays;
@end
@implementation TestTile
- (NSSize)size { return NSMakeSize(128,128); }
- (void)display { self.displays++; }
@end

static void waitForDisplay(TestTile *tile, BOOL custom) {
    NSDate *limit = [NSDate dateWithTimeIntervalSinceNow:4];
    while (!tile.displays && limit.timeIntervalSinceNow > 0) {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
    assert(tile.displays && [NSThread isMainThread]);
    if (custom) {
        assert([tile.contentView isKindOfClass:NSImageView.class]);
        NSImage *image = ((NSImageView *)tile.contentView).image;
        assert(image.isValid && image.size.width == 512 && image.size.height == 512);
    } else {
        assert(!tile.contentView);
    }
    tile.displays = 0;
}

static void notify(void) {
    [NSDistributedNotificationCenter.defaultCenter
        postNotificationName:@"com.cclink.studio.dock-icon-changed"
        object:nil userInfo:@{} deliverImmediately:YES];
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        assert(argc == 3);
        NSString *home = NSProcessInfo.processInfo.environment[@"HOME"];
        assert([home.lastPathComponent isEqual:@"home"]);
        assert([home.stringByDeletingLastPathComponent.lastPathComponent hasPrefix:@"studio-personalization-"]);
        assert([NSHomeDirectory().stringByResolvingSymlinksInPath isEqual:home.stringByResolvingSymlinksInPath]);
        [NSApplication sharedApplication];
        NSBundle *app = [NSBundle bundleWithPath:@(argv[1])];
        NSString *name = [app objectForInfoDictionaryKey:@"NSDockTilePlugIn"];
        assert([name isEqual:@"CCLinkStudioDockTile.plugin"]);
        NSBundle *bundle = [NSBundle bundleWithURL:[app.builtInPlugInsURL URLByAppendingPathComponent:name]];
        id<NSDockTilePlugIn> plugin = [[bundle.principalClass alloc] init];
        assert([plugin conformsToProtocol:@protocol(NSDockTilePlugIn)]);
        TestTile *tile = [TestTile new];
        BOOL custom = [@(argv[2]) isEqual:@"custom"];
        [plugin setDockTile:(NSDockTile *)tile];
        waitForDisplay(tile, custom);
        if (custom) {
            NSString *path = [home stringByAppendingPathComponent:@"Library/Application Support/CCLink Studio/personalization/dock.png"];
            NSData *png = [NSData dataWithContentsOfFile:path];
            assert(png.length > 64);
            for (NSData *bad in @[[png subdataWithRange:NSMakeRange(0, 32)],
                                  [NSMutableData dataWithLength:2097153]]) {
                assert([bad writeToFile:path atomically:YES]);
                notify();
                waitForDisplay(tile, NO);
                assert([png writeToFile:path atomically:YES]);
                notify();
                waitForDisplay(tile, YES);
            }
        }
        [plugin setDockTile:nil];
        notify();
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.15]];
        assert(!tile.displays);
        printf("PASS Dock tile %s\n", argv[2]);
    }
}
