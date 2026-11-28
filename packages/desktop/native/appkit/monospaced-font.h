// The system's monospaced face, safe to ask for from any thread.
#pragma once

#import <AppKit/AppKit.h>

namespace ngn::appkit {

// `+[NSFont monospacedSystemFontOfSize:weight:]`, never nil. AppKit's own answers nil now and then
// when two threads ask at once, and text is measured on the JS thread while the main thread draws.
// Each size and weight is made once, under a lock, asking again while AppKit answers nil; when it
// never answers, the user's fixed-pitch font stands in, and the system font after that.
NSFont *monospacedSystemFont(CGFloat size, NSFontWeight weight);

} // namespace ngn::appkit
