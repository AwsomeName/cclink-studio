// Loaded by macOS, independently of Electron. Never load the user's settings or source photo.
#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <fcntl.h>
#import <sys/stat.h>
#import <unistd.h>

static NSString *const IconChanged = @"com.cclink.studio.dock-icon-changed";

static CGImageRef CopyDockImage(void) CF_RETURNS_RETAINED;
static CGImageRef CopyDockImage(void) {
    NSURL *base = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory
                                                      inDomains:NSUserDomainMask].firstObject;
    NSURL *url = [base URLByAppendingPathComponent:@"CCLink Studio/personalization/dock.png"];
    if (!url) return NULL;
    int fd = open(url.fileSystemRepresentation, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0) return NULL;
    struct stat info;
    if (fstat(fd, &info) != 0 || !S_ISREG(info.st_mode) || info.st_uid != getuid() ||
        info.st_size < 33 || info.st_size > 2 * 1024 * 1024) {
        close(fd);
        return NULL;
    }
    NSMutableData *data = [NSMutableData dataWithLength:(NSUInteger)info.st_size];
    ssize_t count = read(fd, data.mutableBytes, data.length);
    close(fd);
    // Require a single, normalized 512-square PNG before decoding in the Dock host.
    static const unsigned char header[] = {
        137,80,78,71,13,10,26,10, 0,0,0,13, 'I','H','D','R', 0,0,2,0, 0,0,2,0
    };
    if (count != info.st_size || memcmp(data.bytes, header, sizeof(header)) != 0) return NULL;
    CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
    if (!src) return NULL;
    CGImageRef image = NULL;
    if (CGImageSourceGetCount(src) == 1 && CGImageSourceGetStatus(src) == kCGImageStatusComplete) {
        NSDictionary *options = @{(__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES};
        image = CGImageSourceCreateImageAtIndex(src, 0, (__bridge CFDictionaryRef)options);
        if (image && CGImageSourceGetStatusAtIndex(src, 0) != kCGImageStatusComplete) {
            CGImageRelease(image);
            image = NULL;
        }
    }
    CFRelease(src);
    return image;
}

@interface CCLinkStudioDockTile : NSObject <NSDockTilePlugIn>
@property(nonatomic, strong) NSDockTile *tile;
@property(nonatomic) BOOL loading;
@property(nonatomic) BOOL pending;
@end

@implementation CCLinkStudioDockTile
- (void)setDockTile:(NSDockTile *)tile {
    NSDistributedNotificationCenter *center = NSDistributedNotificationCenter.defaultCenter;
    [center removeObserver:self];
    self.tile = tile;
    self.pending = NO;
    if (!tile) return;
    [center addObserver:self selector:@selector(iconChanged:) name:IconChanged object:nil
      suspensionBehavior:NSNotificationSuspensionBehaviorCoalesce];
    [self refresh];
}

- (void)iconChanged:(NSNotification *)notification {
    // A notification may come from another process. Ignore its entire payload.
    [self refresh];
}

- (void)refresh {
    if (!self.tile) return;
    if (self.loading) {
        self.pending = YES;
        return;
    }
    self.loading = YES;
    __weak CCLinkStudioDockTile *weakSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        CGImageRef image = CopyDockImage();
        dispatch_async(dispatch_get_main_queue(), ^{
            CCLinkStudioDockTile *plugin = weakSelf;
            plugin.loading = NO;
            NSDockTile *tile = plugin.tile;
            if (plugin.pending) {
                plugin.pending = NO;
                [plugin refresh];
            } else if (tile) {
                NSImageView *view = nil;
                if (image) {
                    view = [[NSImageView alloc] initWithFrame:(NSRect){NSZeroPoint, tile.size}];
                    view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
                    view.imageScaling = NSImageScaleProportionallyUpOrDown;
                    view.image = [[NSImage alloc] initWithCGImage:image size:NSZeroSize];
                }
                tile.contentView = view;
                [tile display];
            }
            if (image) CGImageRelease(image);
        });
    });
}
@end
