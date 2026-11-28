#include "drawn-icon.h"

#include <wincodec.h>
#include <winrt/base.h>

#include <algorithm>
#include <cstring>
#include <vector>

namespace ngn::winui {

HICON drawnIcon(int size, const std::function<void(ID2D1DeviceContext *)> &draw) {
  if (size <= 0) {
    return nullptr;
  }
  winrt::com_ptr<IWICImagingFactory> wic;
  winrt::com_ptr<IWICBitmap> bitmap;
  winrt::com_ptr<ID2D1Factory1> factory;
  winrt::com_ptr<ID2D1RenderTarget> target;
  if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(wic.put()))) ||
      FAILED(wic->CreateBitmap(size, size, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnLoad, bitmap.put())) ||
      FAILED(D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, __uuidof(ID2D1Factory1), nullptr, factory.put_void())) ||
      FAILED(factory->CreateWicBitmapRenderTarget(
          bitmap.get(),
          D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_SOFTWARE, D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED)),
          target.put()))) {
    return nullptr;
  }
  auto context = target.try_as<ID2D1DeviceContext>();
  if (!context) {
    return nullptr;
  }
  context->BeginDraw();
  context->Clear(D2D1::ColorF(0, 0, 0, 0));
  draw(context.get());
  if (FAILED(context->EndDraw())) {
    return nullptr;
  }
  std::vector<uint8_t> pixels(static_cast<size_t>(size) * size * 4);
  WICRect all{0, 0, size, size};
  if (FAILED(bitmap->CopyPixels(&all, size * 4, static_cast<UINT>(pixels.size()), pixels.data()))) {
    return nullptr;
  }
  // An icon's colour is straight, not premultiplied by its alpha.
  for (size_t i = 0; i < pixels.size(); i += 4) {
    if (uint8_t alpha = pixels[i + 3]; alpha != 0 && alpha != 255) {
      for (size_t c = 0; c < 3; ++c) {
        pixels[i + c] = static_cast<uint8_t>(std::min(255, pixels[i + c] * 255 / alpha));
      }
    }
  }
  BITMAPV5HEADER header{};
  header.bV5Size = sizeof header;
  header.bV5Width = size;
  header.bV5Height = -size;
  header.bV5Planes = 1;
  header.bV5BitCount = 32;
  header.bV5Compression = BI_BITFIELDS;
  header.bV5RedMask = 0x00ff0000;
  header.bV5GreenMask = 0x0000ff00;
  header.bV5BlueMask = 0x000000ff;
  header.bV5AlphaMask = 0xff000000;
  void *bits = nullptr;
  HDC screen = GetDC(nullptr);
  HBITMAP color = CreateDIBSection(screen, reinterpret_cast<BITMAPINFO *>(&header), DIB_RGB_COLORS, &bits, nullptr, 0);
  ReleaseDC(nullptr, screen);
  if (!color) {
    return nullptr;
  }
  std::memcpy(bits, pixels.data(), pixels.size());
  HBITMAP mask = CreateBitmap(size, size, 1, 1, nullptr);
  ICONINFO info{TRUE, 0, 0, mask, color};
  HICON icon = CreateIconIndirect(&info);
  DeleteObject(mask);
  DeleteObject(color);
  return icon;
}

} // namespace ngn::winui
