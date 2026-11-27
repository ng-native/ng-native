#include "d2d.h"

#include <d3d11.h>
#include <dxgi1_2.h>
#include <microsoft.ui.xaml.media.dxinterop.h>

#include <cmath>

namespace ngn::winui {

namespace {

winrt::com_ptr<ID3D11Device> makeD3dDevice() {
  winrt::com_ptr<ID3D11Device> device;
  UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
  for (auto type : {D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP}) {
    if (SUCCEEDED(D3D11CreateDevice(nullptr, type, nullptr, flags, nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, nullptr))) {
      return device;
    }
  }
  return nullptr;
}

} // namespace

ID2D1Device *d2dDevice() {
  static winrt::com_ptr<ID2D1Device> device = []() -> winrt::com_ptr<ID2D1Device> {
    auto d3d = makeD3dDevice();
    if (!d3d) {
      return nullptr;
    }
    winrt::com_ptr<ID2D1Factory1> factory;
    D2D1_FACTORY_OPTIONS options{};
    if (FAILED(D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, __uuidof(ID2D1Factory1), &options, factory.put_void()))) {
      return nullptr;
    }
    winrt::com_ptr<ID2D1Device> d2d;
    if (FAILED(factory->CreateDevice(d3d.as<IDXGIDevice>().get(), d2d.put()))) {
      return nullptr;
    }
    return d2d;
  }();
  return device.get();
}

D2D1_COLOR_F colorOf(uint32_t argb) {
  return {((argb >> 16) & 0xFF) / 255.0f, ((argb >> 8) & 0xFF) / 255.0f, (argb & 0xFF) / 255.0f, ((argb >> 24) & 0xFF) / 255.0f};
}

void drawImage(
    const winrt::Microsoft::UI::Xaml::Controls::Image &image,
    double width,
    double height,
    double scale,
    const std::function<void(ID2D1DeviceContext *context)> &draw) {
  int pixelWidth = static_cast<int>(std::ceil(width * scale));
  int pixelHeight = static_cast<int>(std::ceil(height * scale));
  auto *device = d2dDevice();
  if (pixelWidth <= 0 || pixelHeight <= 0 || !device) {
    image.Source(nullptr);
    return;
  }
  winrt::Microsoft::UI::Xaml::Media::Imaging::SurfaceImageSource source(pixelWidth, pixelHeight);
  auto native = source.as<ISurfaceImageSourceNativeWithD2D>();
  if (FAILED(native->SetDevice(device))) {
    image.Source(nullptr);
    return;
  }
  RECT area{0, 0, pixelWidth, pixelHeight};
  POINT offset{};
  winrt::com_ptr<ID2D1DeviceContext> context;
  if (FAILED(native->BeginDraw(area, __uuidof(ID2D1DeviceContext), context.put_void(), &offset))) {
    image.Source(nullptr);
    return;
  }
  // The surface may be an atlas: its update rectangle starts at `offset`.
  context->SetTransform(
      D2D1::Matrix3x2F::Scale(static_cast<float>(scale), static_cast<float>(scale)) *
      D2D1::Matrix3x2F::Translation(static_cast<float>(offset.x), static_cast<float>(offset.y)));
  context->Clear(D2D1::ColorF(0, 0, 0, 0));
  draw(context.get());
  native->EndDraw();
  image.Source(source);
  image.Width(width);
  image.Height(height);
}

} // namespace ngn::winui
