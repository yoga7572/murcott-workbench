#import <AppKit/AppKit.h>
#include <node_api.h>

static __weak NSWindow *stage;
static NSWindow *mb_bw_host_window(int32_t wid) { return wid == 1 ? stage : nil; }
#define MB_BW_CLASS_PREFIX Murcott
#include "apple_backdrop_warp.h"

static int32_t warp;
static NSVisualEffectView *frost;
static NSPanel *coat;
enum { cols = 12, rows = 32, frames = 99 };

static void clearOpening(void) {
  if (warp) mb_backdrop_warp_close(warp);
  warp = 0;
  [frost removeFromSuperview];
  frost = nil;
  [coat orderOut:nil];
  [coat close];
  coat = nil;
  stage = nil;
}

static napi_value boolean(napi_env env, BOOL value) {
  napi_value result;
  napi_get_boolean(env, value, &result);
  return result;
}

static void *arrayData(napi_env env, napi_value input, napi_typedarray_type type, size_t count) {
  napi_typedarray_type actual;
  size_t n;
  void *data;
  if (napi_get_typedarray_info(env, input, &actual, &n, &data, NULL, NULL) != napi_ok ||
      type != actual || count != n) return NULL;
  return data;
}

static napi_value start(napi_env env, napi_callback_info info) {
  size_t count = 3, len;
  napi_value args[3];
  void *handle;
  const char *background = getenv("MURCOTT_BACKGROUND_LAUNCH");
  if (![NSThread isMainThread] || (background && strcmp(background, "1") == 0) ||
      napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 3 ||
      napi_get_buffer_info(env, args[0], &handle, &len) != napi_ok || len != sizeof(void *))
    return boolean(env, NO);
  const float *grid = arrayData(env, args[1], napi_float32_array, frames * (cols + 1) * (rows + 1) * 2);
  const double *effects = arrayData(env, args[2], napi_float64_array, frames * 3);
  if (!grid || !effects) return boolean(env, NO);
  @try {
    clearOpening();
    // Only the main process supplies Electron's NSView handle. The renderer owns the motion track.
    void *view;
    memcpy(&view, handle, sizeof(view));
    stage = [(__bridge NSView *)view window];
    if (!stage.isVisible) return boolean(env, NO);
    warp = mb_backdrop_warp_open_fullscreen(1, cols, rows, 1, 0.5);
    if (warp && !mb_backdrop_warp_play(warp, cols, rows, frames, grid, effects, 4130.0)) {
      mb_backdrop_warp_close(warp);
      warp = 0;
    }
    frost = [[NSVisualEffectView alloc] initWithFrame:NSZeroRect];
    frost.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    frost.material = NSVisualEffectMaterialUnderWindowBackground;
    frost.state = NSVisualEffectStateActive;
    frost.wantsLayer = YES;
    frost.layer.masksToBounds = YES;
    frost.layer.cornerCurve = kCACornerCurveContinuous;
    [stage.contentView addSubview:frost positioned:NSWindowBelow relativeTo:nil];
    return boolean(env, warp != 0);
  } @catch (NSException *error) {
    clearOpening();
    return boolean(env, NO);
  }
}

static napi_value place(napi_env env, napi_callback_info info) {
  size_t count = 8;
  napi_value args[8];
  double v[8];
  if (!stage || ![NSThread isMainThread] ||
      napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 8)
    return boolean(env, NO);
  for (int i = 0; i < 8; i++)
    if (napi_get_value_double(env, args[i], v + i) != napi_ok || !isfinite(v[i]))
      return boolean(env, NO);
  @try {
    if (v[5] > 0) {
      NSView *base = stage.contentView;
      CGFloat y = base.isFlipped ? v[1] : NSHeight(base.bounds) - v[1] - v[3];
      [CATransaction begin];
      [CATransaction setDisableActions:YES];
      frost.frame = NSMakeRect(v[0], y, v[2], v[3]);
      frost.layer.cornerRadius = v[4];
      frost.alphaValue = v[5];
      [CATransaction commit];
    }
    if (v[7] > 0) {
      NSScreen *screen = stage.screen;
      CGFloat height = NSMinY(screen.visibleFrame) - NSMinY(screen.frame);
      if (height > 2) {
        NSRect bounds = NSMakeRect(NSMidX(screen.frame) - v[6] / 2, NSMinY(screen.frame), v[6], height);
        if (!coat) {
          coat = [[MB_BW_PANEL_CLS alloc] initWithContentRect:bounds
            styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
            backing:NSBackingStoreBuffered defer:NO];
          mb_apple_overlay_configure_panel(coat, YES);
          coat.backgroundColor = [NSColor colorWithSRGBRed:42/255.0 green:26/255.0 blue:32/255.0 alpha:1];
          coat.level = kCGDockWindowLevel - 1;
          coat.alphaValue = v[7];
          [coat orderFront:nil];
        }
        [coat setFrame:bounds display:NO];
        coat.alphaValue = v[7];
      }
    } else if (coat) {
      [coat orderOut:nil];
      [coat close];
      coat = nil;
    }
    if (warp && v[5] >= 1) {
      mb_backdrop_warp_close(warp);
      warp = 0;
    }
    return boolean(env, YES);
  } @catch (NSException *error) {
    clearOpening();
    return boolean(env, NO);
  }
}

static napi_value closeStage(napi_env env, napi_callback_info info) {
  if ([NSThread isMainThread]) clearOpening();
  return boolean(env, YES);
}

NAPI_MODULE_INIT() {
  const napi_property_descriptor methods[] = {
    { "start", NULL, start, NULL, NULL, NULL, napi_default, NULL },
    { "place", NULL, place, NULL, NULL, NULL, napi_default, NULL },
    { "close", NULL, closeStage, NULL, NULL, NULL, napi_default, NULL }
  };
  napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods);
  return exports;
}
