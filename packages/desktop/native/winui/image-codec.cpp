// WIC decodes and encodes; the steps are drawn on premultiplied BGRA pixels in memory, a resize by
// WIC's high-quality cubic scaler and a rotation by bilinear sampling, its corners transparent, as
// the GTK backend's cairo draws them.
#include "services.h"

#include "dwrite-text.h"

#include <wincodec.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <stdexcept>
#include <vector>

namespace ngn::winui {

namespace {

// COM for this thread, as WIC needs it: the multithreaded apartment, unless the thread already
// joined another, which serves as well.
class ComApartment {
 public:
  ComApartment() : initialized_(SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) {}
  ~ComApartment() {
    if (initialized_) {
      CoUninitialize();
    }
  }
  ComApartment(const ComApartment &) = delete;
  ComApartment &operator=(const ComApartment &) = delete;

 private:
  bool initialized_;
};

void check(HRESULT result, const char *what) {
  if (FAILED(result)) {
    throw std::runtime_error(what);
  }
}

winrt::com_ptr<IWICImagingFactory> imagingFactory() {
  winrt::com_ptr<IWICImagingFactory> factory;
  check(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(factory.put())),
        "Windows Imaging Component is not available");
  return factory;
}

// Premultiplied BGRA, four bytes a pixel, rows packed.
struct Pixels {
  int width{0};
  int height{0};
  std::vector<uint8_t> data;
  Pixels(int w, int h) : width(w), height(h), data(static_cast<size_t>(w) * static_cast<size_t>(h) * 4, 0) {}
  uint8_t *at(int x, int y) {
    return data.data() + (static_cast<size_t>(y) * static_cast<size_t>(width) + static_cast<size_t>(x)) * 4;
  }
  const uint8_t *at(int x, int y) const {
    return data.data() + (static_cast<size_t>(y) * static_cast<size_t>(width) + static_cast<size_t>(x)) * 4;
  }
  UINT stride() const {
    return static_cast<UINT>(width) * 4;
  }
};

// The decoder of `bytes`' first frame, over a stream that reads them in place: `bytes` outlives it.
struct Decoded {
  winrt::com_ptr<IWICStream> stream;
  winrt::com_ptr<IWICBitmapFrameDecode> frame;
};

std::optional<Decoded> decode(IWICImagingFactory *factory, const std::string &bytes) {
  if (bytes.empty() || bytes.size() > 0xFFFFFFFF) {
    return std::nullopt;
  }
  Decoded decoded;
  winrt::com_ptr<IWICBitmapDecoder> decoder;
  if (FAILED(factory->CreateStream(decoded.stream.put())) ||
      FAILED(decoded.stream->InitializeFromMemory(reinterpret_cast<BYTE *>(const_cast<char *>(bytes.data())),
                                                  static_cast<DWORD>(bytes.size()))) ||
      FAILED(factory->CreateDecoderFromStream(decoded.stream.get(), nullptr, WICDecodeMetadataCacheOnDemand, decoder.put())) ||
      FAILED(decoder->GetFrame(0, decoded.frame.put()))) {
    return std::nullopt;
  }
  return decoded;
}

// The frame's orientation (1 to 8, as Exif numbers them), 1 where it has none.
int orientationOf(IWICBitmapFrameDecode *frame) {
  winrt::com_ptr<IWICMetadataQueryReader> reader;
  if (FAILED(frame->GetMetadataQueryReader(reader.put()))) {
    return 1;
  }
  for (const wchar_t *query : {L"System.Photo.Orientation", L"/app1/ifd/{ushort=274}", L"/ifd/{ushort=274}"}) {
    PROPVARIANT value;
    PropVariantInit(&value);
    if (SUCCEEDED(reader->GetMetadataByName(query, &value))) {
      int orientation = value.vt == VT_UI2 ? value.uiVal : 1;
      PropVariantClear(&value);
      if (orientation >= 1 && orientation <= 8) {
        return orientation;
      }
    }
  }
  return 1;
}

Pixels pixelsOf(IWICImagingFactory *factory, IWICBitmapSource *source) {
  UINT width = 0, height = 0;
  check(source->GetSize(&width, &height), "Image cannot be found");
  if (width == 0 || height == 0 || width > 0x7FFF || height > 0x7FFF) {
    throw std::runtime_error("Image cannot be found");
  }
  winrt::com_ptr<IWICFormatConverter> converter;
  check(factory->CreateFormatConverter(converter.put()), "Could not convert the image");
  check(converter->Initialize(source, GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, nullptr, 0,
                              WICBitmapPaletteTypeMedianCut),
        "Could not convert the image");
  Pixels pixels(static_cast<int>(width), static_cast<int>(height));
  check(converter->CopyPixels(nullptr, pixels.stride(), static_cast<UINT>(pixels.data.size()), pixels.data.data()),
        "Could not decode the image");
  return pixels;
}

// The image turned the right way up by its orientation.
Pixels upright(const Pixels &image, int orientation) {
  if (orientation == 1) {
    return image;
  }
  int w = image.width, h = image.height;
  bool quarter = orientation >= 5;
  Pixels out(quarter ? h : w, quarter ? w : h);
  for (int y = 0; y < out.height; ++y) {
    for (int x = 0; x < out.width; ++x) {
      int sx = x, sy = y;
      switch (orientation) {
        case 2: sx = w - 1 - x; break;
        case 3: sx = w - 1 - x; sy = h - 1 - y; break;
        case 4: sy = h - 1 - y; break;
        case 5: sx = y; sy = x; break;
        case 6: sx = y; sy = h - 1 - x; break;
        case 7: sx = w - 1 - y; sy = h - 1 - x; break;
        case 8: sx = w - 1 - y; sy = x; break;
        default: break;
      }
      std::copy_n(image.at(sx, sy), 4, out.at(x, y));
    }
  }
  return out;
}

Pixels crop(const Pixels &image, const ImageStep &step) {
  Pixels out(step.size.width, step.size.height);
  for (int y = 0; y < out.height; ++y) {
    int sy = y + step.y;
    if (sy < 0 || sy >= image.height) {
      continue;
    }
    for (int x = 0; x < out.width; ++x) {
      int sx = x + step.x;
      if (sx >= 0 && sx < image.width) {
        std::copy_n(image.at(sx, sy), 4, out.at(x, y));
      }
    }
  }
  return out;
}

Pixels flip(const Pixels &image, bool horizontal) {
  Pixels out(image.width, image.height);
  for (int y = 0; y < image.height; ++y) {
    for (int x = 0; x < image.width; ++x) {
      int sx = horizontal ? image.width - 1 - x : x;
      int sy = horizontal ? y : image.height - 1 - y;
      std::copy_n(image.at(sx, sy), 4, out.at(x, y));
    }
  }
  return out;
}

Pixels resize(IWICImagingFactory *factory, Pixels &image, ImageSize size) {
  winrt::com_ptr<IWICBitmap> bitmap;
  check(factory->CreateBitmapFromMemory(static_cast<UINT>(image.width), static_cast<UINT>(image.height), GUID_WICPixelFormat32bppPBGRA,
                                        image.stride(), static_cast<UINT>(image.data.size()), image.data.data(), bitmap.put()),
        "Could not draw the image");
  winrt::com_ptr<IWICBitmapScaler> scaler;
  check(factory->CreateBitmapScaler(scaler.put()), "Could not draw the image");
  check(scaler->Initialize(bitmap.get(), static_cast<UINT>(size.width), static_cast<UINT>(size.height),
                           WICBitmapInterpolationModeHighQualityCubic),
        "Could not draw the image");
  Pixels out(size.width, size.height);
  check(scaler->CopyPixels(nullptr, out.stride(), static_cast<UINT>(out.data.size()), out.data.data()), "Could not draw the image");
  return out;
}

// Turned `degrees` clockwise about its centre into a canvas of the step's size: each pixel sampled
// bilinearly from the image, transparent outside it. A quarter turn lands on whole pixels.
Pixels rotate(const Pixels &image, const ImageStep &step) {
  Pixels out(step.size.width, step.size.height);
  double radians = step.degrees * 3.14159265358979323846 / 180;
  double cosine = std::cos(radians), sine = std::sin(radians);
  if (std::fmod(step.degrees, 90) == 0) {
    cosine = std::round(cosine);
    sine = std::round(sine);
  }
  auto sample = [&image](int x, int y, int channel) -> double {
    return x < 0 || y < 0 || x >= image.width || y >= image.height ? 0 : image.at(x, y)[channel];
  };
  for (int y = 0; y < out.height; ++y) {
    for (int x = 0; x < out.width; ++x) {
      double dx = x + 0.5 - out.width / 2.0, dy = y + 0.5 - out.height / 2.0;
      double sx = dx * cosine + dy * sine + image.width / 2.0 - 0.5;
      double sy = -dx * sine + dy * cosine + image.height / 2.0 - 0.5;
      int x0 = static_cast<int>(std::floor(sx)), y0 = static_cast<int>(std::floor(sy));
      double fx = sx - x0, fy = sy - y0;
      if (x0 < -1 || y0 < -1 || x0 >= image.width || y0 >= image.height) {
        continue;
      }
      for (int channel = 0; channel < 4; ++channel) {
        double top = sample(x0, y0, channel) * (1 - fx) + sample(x0 + 1, y0, channel) * fx;
        double bottom = sample(x0, y0 + 1, channel) * (1 - fx) + sample(x0 + 1, y0 + 1, channel) * fx;
        out.at(x, y)[channel] = static_cast<uint8_t>(std::clamp(std::lround(top * (1 - fy) + bottom * fy), 0L, 255L));
      }
    }
  }
  return out;
}

Pixels apply(IWICImagingFactory *factory, Pixels &image, const ImageStep &step) {
  if (step.size.width <= 0 || step.size.height <= 0 || step.size.width > 0x7FFF || step.size.height > 0x7FFF) {
    throw std::runtime_error("Could not draw the image at that size");
  }
  switch (step.kind) {
    case ImageStep::Kind::Crop:
      return crop(image, step);
    case ImageStep::Kind::Resize:
      return resize(factory, image, step.size);
    case ImageStep::Kind::FlipHorizontal:
      return flip(image, true);
    case ImageStep::Kind::FlipVertical:
      return flip(image, false);
    case ImageStep::Kind::Rotate:
      return rotate(image, step);
  }
  return image;
}

std::string encode(IWICImagingFactory *factory, Pixels &image, const std::string &format, double quality) {
  bool jpeg = format == "jpeg" || format == "jpg";
  winrt::com_ptr<IStream> stream;
  check(CreateStreamOnHGlobal(nullptr, TRUE, stream.put()), "Cannot create image data for given image format");
  winrt::com_ptr<IWICBitmapEncoder> encoder;
  check(factory->CreateEncoder(jpeg ? GUID_ContainerFormatJpeg : GUID_ContainerFormatPng, nullptr, encoder.put()),
        "Cannot create image data for given image format");
  check(encoder->Initialize(stream.get(), WICBitmapEncoderNoCache), "Cannot create image data for given image format");
  winrt::com_ptr<IWICBitmapFrameEncode> frame;
  winrt::com_ptr<IPropertyBag2> options;
  check(encoder->CreateNewFrame(frame.put(), options.put()), "Cannot create image data for given image format");
  if (jpeg && options) {
    PROPBAG2 option{};
    option.pstrName = const_cast<LPOLESTR>(L"ImageQuality");
    VARIANT value;
    VariantInit(&value);
    value.vt = VT_R4;
    value.fltVal = static_cast<float>(std::clamp(quality, 0.0, 1.0));
    options->Write(1, &option, &value);
  }
  check(frame->Initialize(options.get()), "Cannot create image data for given image format");
  check(frame->SetSize(static_cast<UINT>(image.width), static_cast<UINT>(image.height)), "Cannot create image data for given image format");
  WICPixelFormatGUID pixelFormat = jpeg ? GUID_WICPixelFormat24bppBGR : GUID_WICPixelFormat32bppBGRA;
  check(frame->SetPixelFormat(&pixelFormat), "Cannot create image data for given image format");

  winrt::com_ptr<IWICBitmap> bitmap;
  check(factory->CreateBitmapFromMemory(static_cast<UINT>(image.width), static_cast<UINT>(image.height), GUID_WICPixelFormat32bppPBGRA,
                                        image.stride(), static_cast<UINT>(image.data.size()), image.data.data(), bitmap.put()),
        "Cannot create image data for given image format");
  // Straight alpha first; JPEG, which has none, then keeps the colour channels as they are.
  winrt::com_ptr<IWICFormatConverter> straight;
  check(factory->CreateFormatConverter(straight.put()), "Cannot create image data for given image format");
  check(straight->Initialize(bitmap.get(), GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom),
        "Cannot create image data for given image format");
  winrt::com_ptr<IWICBitmapSource> source = straight;
  if (jpeg) {
    winrt::com_ptr<IWICFormatConverter> opaque;
    check(factory->CreateFormatConverter(opaque.put()), "Cannot create image data for given image format");
    check(opaque->Initialize(straight.get(), GUID_WICPixelFormat24bppBGR, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom),
          "Cannot create image data for given image format");
    source = opaque;
  }
  check(frame->WriteSource(source.get(), nullptr), "Cannot create image data for given image format");
  check(frame->Commit(), "Cannot create image data for given image format");
  check(encoder->Commit(), "Cannot create image data for given image format");

  STATSTG stat{};
  check(stream->Stat(&stat, STATFLAG_NONAME), "Cannot create image data for given image format");
  LARGE_INTEGER start{};
  check(stream->Seek(start, STREAM_SEEK_SET, nullptr), "Cannot create image data for given image format");
  std::string out(static_cast<size_t>(stat.cbSize.QuadPart), '\0');
  ULONG read = 0;
  check(stream->Read(out.data(), static_cast<ULONG>(out.size()), &read), "Cannot create image data for given image format");
  out.resize(read);
  return out;
}

class WicCodec final : public ImageCodec {
 public:
  std::optional<ImageSize> size(const std::string &bytes) override {
    ComApartment com;
    try {
      auto factory = imagingFactory();
      auto decoded = decode(factory.get(), bytes);
      UINT width = 0, height = 0;
      if (!decoded || FAILED(decoded->frame->GetSize(&width, &height)) || width == 0 || height == 0) {
        return std::nullopt;
      }
      ImageSize size{static_cast<int>(width), static_cast<int>(height)};
      // 5 to 8 turn the image a quarter.
      if (orientationOf(decoded->frame.get()) >= 5) {
        std::swap(size.width, size.height);
      }
      return size;
    } catch (const std::runtime_error &) {
      return std::nullopt;
    }
  }

  bool encodes(const std::string &format) override {
    // Windows has a WebP decoder (with the Store's extension) but no encoder.
    return format == "jpeg" || format == "jpg" || format == "png";
  }

  std::string render(const std::string &bytes, const std::vector<ImageStep> &steps, const std::string &format, double quality) override {
    ComApartment com;
    if (!encodes(format)) {
      throw std::runtime_error("Cannot create image data for given image format");
    }
    auto factory = imagingFactory();
    auto decoded = decode(factory.get(), bytes);
    if (!decoded) {
      throw std::runtime_error("Image cannot be found");
    }
    auto image = upright(pixelsOf(factory.get(), decoded->frame.get()), orientationOf(decoded->frame.get()));
    for (const auto &step : steps) {
      image = apply(factory.get(), image, step);
    }
    return encode(factory.get(), image, format, quality);
  }
};

} // namespace

std::shared_ptr<ImageCodec> makeImageCodec() {
  return std::make_shared<WicCodec>();
}

std::optional<std::pair<double, double>> imagePixelSize(const std::string &path) {
  ComApartment com;
  try {
    auto factory = imagingFactory();
    winrt::com_ptr<IWICBitmapDecoder> decoder;
    winrt::com_ptr<IWICBitmapFrameDecode> frame;
    UINT width = 0, height = 0;
    if (FAILED(factory->CreateDecoderFromFilename(windowsPath(path).c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand,
                                                  decoder.put())) ||
        FAILED(decoder->GetFrame(0, frame.put())) || FAILED(frame->GetSize(&width, &height)) || width == 0 || height == 0) {
      return std::nullopt;
    }
    return std::make_pair(static_cast<double>(width), static_cast<double>(height));
  } catch (const std::runtime_error &) {
    return std::nullopt;
  }
}

} // namespace ngn::winui
