// Direct2D for what XAML has no element for: a Paragraph's text, laid out by DirectWrite as it was
// measured (dwrite-text.h), and later svg and the boxes XAML's Border cannot draw. One Direct3D 11
// device and its Direct2D device serve every surface, on the UI thread.
//
// A drawing goes into a XAML SurfaceImageSource at the pixel size of the view's logical size times
// the window's scale, shown by an Image stretched over the view, so it stays sharp at every scale.
#pragma once

#include <d2d1_3.h>
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.Media.Imaging.h>

#include <functional>

// windows.h, which the DirectX headers include, defines GetCurrentTime, a WinUI method name.
#undef GetCurrentTime

namespace ngn::winui {

// The shared Direct2D device, made on first use. Null when the machine has no Direct3D 11 device,
// not even WARP.
ID2D1Device *d2dDevice();

// Draws into `image` a fresh SurfaceImageSource `width` by `height` logical pixels at `scale`, with
// `draw` given a device context whose units are logical pixels, cleared to transparent. An empty
// size leaves the image with no source.
void drawImage(
    const winrt::Microsoft::UI::Xaml::Controls::Image &image,
    double width,
    double height,
    double scale,
    const std::function<void(ID2D1DeviceContext *context)> &draw);

// 0xAARRGGBB as Direct2D's colour.
D2D1_COLOR_F colorOf(uint32_t argb);

} // namespace ngn::winui
