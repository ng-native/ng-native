#include "d2d-canvas.h"

#include "d2d.h"
#include "dwrite-text.h"

#include <algorithm>
#include <cmath>

namespace ngn::winui {

namespace {

D2D1_MATRIX_3X2_F matrixOf(const SvgMatrix &m) {
  return D2D1::Matrix3x2F(static_cast<float>(m.a), static_cast<float>(m.b), static_cast<float>(m.c), static_cast<float>(m.d),
                          static_cast<float>(m.e), static_cast<float>(m.f));
}

uint32_t withOpacity(uint32_t argb, double opacity) {
  auto alpha = static_cast<uint32_t>(std::lround(((argb >> 24) & 0xFF) * std::clamp(opacity, 0.0, 1.0)));
  return (alpha << 24) | (argb & 0xFFFFFF);
}

DWRITE_FONT_WEIGHT weightOf(const std::string &weight) {
  if (weight == "bold") {
    return DWRITE_FONT_WEIGHT_BOLD;
  }
  int value = std::atoi(weight.c_str());
  return value > 0 ? static_cast<DWRITE_FONT_WEIGHT>(value) : DWRITE_FONT_WEIGHT_NORMAL;
}

winrt::com_ptr<IDWriteTextLayout> textLayout(const std::string &text, double fontSize, const std::string &family, const std::string &weight) {
  winrt::com_ptr<IDWriteTextFormat> format;
  dwriteFactory()->CreateTextFormat(familyOf(family).c_str(), nullptr, weightOf(weight), DWRITE_FONT_STYLE_NORMAL,
                                    DWRITE_FONT_STRETCH_NORMAL, static_cast<float>(fontSize), L"", format.put());
  if (!format) {
    return nullptr;
  }
  format->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
  auto wide = widen(text);
  winrt::com_ptr<IDWriteTextLayout> layout;
  dwriteFactory()->CreateTextLayout(wide.c_str(), static_cast<UINT32>(wide.size()), format.get(), 1e6f, 1e6f, layout.put());
  return layout;
}

} // namespace

D2DCanvas::D2DCanvas(ID2D1DeviceContext *context) : context_(context) {
  context_->GetFactory(factory_.put());
}

D2DCanvas::~D2DCanvas() {
  while (layers_ > 0) {
    context_->PopLayer();
    layers_--;
  }
}

void D2DCanvas::save() {
  State state;
  context_->GetTransform(&state.transform);
  state.layers = layers_;
  states_.push_back(state);
}

void D2DCanvas::restore() {
  if (states_.empty()) {
    return;
  }
  auto state = states_.back();
  states_.pop_back();
  while (layers_ > state.layers) {
    context_->PopLayer();
    layers_--;
  }
  context_->SetTransform(state.transform);
}

void D2DCanvas::concat(const SvgMatrix &matrix) {
  D2D1_MATRIX_3X2_F now;
  context_->GetTransform(&now);
  context_->SetTransform(matrixOf(matrix) * now);
}

winrt::com_ptr<ID2D1PathGeometry> D2DCanvas::geometry(const SvgPath &path, bool evenOdd) const {
  winrt::com_ptr<ID2D1PathGeometry> geometry;
  factory_->CreatePathGeometry(geometry.put());
  winrt::com_ptr<ID2D1GeometrySink> sink;
  geometry->Open(sink.put());
  sink->SetFillMode(evenOdd ? D2D1_FILL_MODE_ALTERNATE : D2D1_FILL_MODE_WINDING);
  bool open = false;
  auto point = [](double x, double y) { return D2D1::Point2F(static_cast<float>(x), static_cast<float>(y)); };
  D2D1_POINT_2F last{};
  for (const auto &s : path.segments) {
    switch (s.op) {
      case SvgPath::Op::Move:
        if (open) {
          sink->EndFigure(D2D1_FIGURE_END_OPEN);
        }
        last = point(s.points[0], s.points[1]);
        sink->BeginFigure(last, D2D1_FIGURE_BEGIN_FILLED);
        open = true;
        break;
      case SvgPath::Op::Line:
        if (!open) {
          sink->BeginFigure(last, D2D1_FIGURE_BEGIN_FILLED);
          open = true;
        }
        last = point(s.points[0], s.points[1]);
        sink->AddLine(last);
        break;
      case SvgPath::Op::Cubic:
        if (!open) {
          sink->BeginFigure(last, D2D1_FIGURE_BEGIN_FILLED);
          open = true;
        }
        last = point(s.points[4], s.points[5]);
        sink->AddBezier({point(s.points[0], s.points[1]), point(s.points[2], s.points[3]), last});
        break;
      case SvgPath::Op::Close:
        if (open) {
          sink->EndFigure(D2D1_FIGURE_END_CLOSED);
          open = false;
        }
        break;
    }
  }
  if (open) {
    sink->EndFigure(D2D1_FIGURE_END_OPEN);
  }
  sink->Close();
  return geometry;
}

winrt::com_ptr<ID2D1Brush> D2DCanvas::brush(const SvgPaint &paint, const winrt::com_ptr<ID2D1Geometry> &) const {
  if (paint.gradient && paint.gradient->stops.size() >= 1) {
    const auto &g = *paint.gradient;
    std::vector<D2D1_GRADIENT_STOP> stops;
    for (const auto &[offset, argb] : g.stops) {
      stops.push_back({static_cast<float>(offset), colorOf(withOpacity(argb, paint.opacity))});
    }
    winrt::com_ptr<ID2D1GradientStopCollection> collection;
    context_->CreateGradientStopCollection(stops.data(), static_cast<UINT32>(stops.size()), collection.put());
    D2D1_BRUSH_PROPERTIES properties{1.0f, matrixOf(g.transform)};
    if (g.radial) {
      winrt::com_ptr<ID2D1RadialGradientBrush> radial;
      context_->CreateRadialGradientBrush(
          D2D1::RadialGradientBrushProperties(
              D2D1::Point2F(static_cast<float>(g.x1), static_cast<float>(g.y1)),
              D2D1::Point2F(static_cast<float>(g.x2 - g.x1), static_cast<float>(g.y2 - g.y1)),
              static_cast<float>(g.r), static_cast<float>(g.r)),
          properties, collection.get(), radial.put());
      return radial;
    }
    winrt::com_ptr<ID2D1LinearGradientBrush> linear;
    context_->CreateLinearGradientBrush(
        D2D1::LinearGradientBrushProperties(
            D2D1::Point2F(static_cast<float>(g.x1), static_cast<float>(g.y1)), D2D1::Point2F(static_cast<float>(g.x2), static_cast<float>(g.y2))),
        properties, collection.get(), linear.put());
    return linear;
  }
  winrt::com_ptr<ID2D1SolidColorBrush> solid;
  context_->CreateSolidColorBrush(colorOf(withOpacity(paint.argb, paint.opacity)), solid.put());
  return solid;
}

winrt::com_ptr<ID2D1StrokeStyle> D2DCanvas::strokeStyle(const SvgStroke &stroke) const {
  static const D2D1_CAP_STYLE caps[] = {D2D1_CAP_STYLE_FLAT, D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_SQUARE};
  static const D2D1_LINE_JOIN joins[] = {D2D1_LINE_JOIN_MITER_OR_BEVEL, D2D1_LINE_JOIN_ROUND, D2D1_LINE_JOIN_BEVEL};
  auto cap = caps[std::clamp(stroke.cap, 0, 2)];
  D2D1_STROKE_STYLE_PROPERTIES properties{cap, cap, cap, joins[std::clamp(stroke.join, 0, 2)],
                                          static_cast<float>(stroke.miterLimit),
                                          stroke.dashes.empty() ? D2D1_DASH_STYLE_SOLID : D2D1_DASH_STYLE_CUSTOM,
                                          static_cast<float>(stroke.dashOffset / std::max(stroke.width, 1e-6))};
  // Direct2D's dashes are in widths of the stroke; svg's are in user units.
  std::vector<float> dashes;
  for (double dash : stroke.dashes) {
    dashes.push_back(static_cast<float>(dash / std::max(stroke.width, 1e-6)));
  }
  winrt::com_ptr<ID2D1StrokeStyle> style;
  factory_->CreateStrokeStyle(properties, dashes.empty() ? nullptr : dashes.data(), static_cast<UINT32>(dashes.size()), style.put());
  return style;
}

void D2DCanvas::pushLayer(ID2D1Geometry *mask, float opacity) {
  context_->PushLayer(D2D1::LayerParameters1(D2D1::InfiniteRect(), mask, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                                             D2D1::IdentityMatrix(), opacity),
                      nullptr);
  layers_++;
}

void D2DCanvas::clip(const SvgPath &path, bool evenOdd) {
  // A layer's mask is in the space the layer is pushed in: the clip's own.
  pushLayer(geometry(path, evenOdd).get(), 1.0f);
}

void D2DCanvas::fill(const SvgPath &path, bool evenOdd, const SvgPaint &paint) {
  auto shape = geometry(path, evenOdd);
  context_->FillGeometry(shape.get(), brush(paint, nullptr).get());
}

void D2DCanvas::stroke(const SvgPath &path, const SvgStroke &stroke, const SvgPaint &paint) {
  auto shape = geometry(path, false);
  context_->DrawGeometry(shape.get(), brush(paint, nullptr).get(), static_cast<float>(stroke.width), strokeStyle(stroke).get());
}

void D2DCanvas::beginLayer(double opacity) {
  opened_.push_back(layers_);
  pushLayer(nullptr, static_cast<float>(std::clamp(opacity, 0.0, 1.0)));
}

void D2DCanvas::endLayer() {
  int to = opened_.empty() ? 0 : opened_.back();
  if (!opened_.empty()) {
    opened_.pop_back();
  }
  while (layers_ > to) {
    context_->PopLayer();
    layers_--;
  }
}

// A mask's content is drawn into nothing for now, and what it masks is drawn whole.
void D2DCanvas::beginMask(bool) {
  opened_.push_back(layers_);
  pushLayer(nullptr, 0.0f);
}

void D2DCanvas::endMask() {
  endLayer();
  opened_.push_back(layers_);
}

void D2DCanvas::endMasked() {
  endLayer();
}

void D2DCanvas::clipToStroke(const SvgPath &path, const SvgStroke &stroke) {
  auto shape = geometry(path, false);
  winrt::com_ptr<ID2D1PathGeometry> outline;
  factory_->CreatePathGeometry(outline.put());
  winrt::com_ptr<ID2D1GeometrySink> sink;
  outline->Open(sink.put());
  shape->Widen(static_cast<float>(stroke.width), strokeStyle(stroke).get(), nullptr, D2D1_DEFAULT_FLATTENING_TOLERANCE, sink.get());
  sink->Close();
  pushLayer(outline.get(), 1.0f);
}

void D2DCanvas::pattern(const SvgPatternTile &, double, const std::function<void(SvgCanvas &)> &) {}

void D2DCanvas::beginFilter(const SvgFilter &) {
  opened_.push_back(layers_);
}

void D2DCanvas::endFilter() {
  endLayer();
}

void D2DCanvas::image(const std::string &, const SvgRect &, const std::string &, int, double) {}

double D2DCanvas::measureText(const std::string &text, double fontSize, const std::string &fontFamily, const std::string &fontWeight) {
  auto layout = textLayout(text, fontSize, fontFamily, fontWeight);
  DWRITE_TEXT_METRICS metrics{};
  if (layout) {
    layout->GetMetrics(&metrics);
  }
  return metrics.widthIncludingTrailingWhitespace;
}

std::vector<SvgGlyphCluster> D2DCanvas::glyphClusters(
    const std::string &text, double fontSize, const std::string &fontFamily, const std::string &fontWeight) {
  // One cluster per character, each its own advance: text along a path places them one by one.
  std::vector<SvgGlyphCluster> clusters;
  auto wide = widen(text);
  double x = 0;
  for (wchar_t c : wide) {
    std::string piece = narrow(std::wstring(1, c));
    double advance = measureText(piece, fontSize, fontFamily, fontWeight);
    auto glyphs = std::make_shared<std::tuple<std::string, double, std::string, std::string>>(piece, fontSize, fontFamily, fontWeight);
    clusters.push_back({.text = piece, .x = x, .advance = advance, .glyphs = glyphs});
    x += advance;
  }
  return clusters;
}

void D2DCanvas::glyphCluster(const SvgGlyphCluster &cluster, double x, double y, const SvgPaint &fill) {
  auto font = std::static_pointer_cast<const std::tuple<std::string, double, std::string, std::string>>(cluster.glyphs);
  if (font) {
    text(std::get<0>(*font), x, y, std::get<1>(*font), std::get<2>(*font), std::get<3>(*font), fill);
  }
}

void D2DCanvas::text(
    const std::string &text,
    double x,
    double y,
    double fontSize,
    const std::string &fontFamily,
    const std::string &fontWeight,
    const SvgPaint &fill) {
  auto layout = textLayout(text, fontSize, fontFamily, fontWeight);
  if (!layout) {
    return;
  }
  DWRITE_LINE_METRICS line{};
  UINT32 count = 0;
  layout->GetLineMetrics(&line, 1, &count);
  // (x, y) is the baseline's start: the layout's top is a baseline above it.
  context_->DrawTextLayout(D2D1::Point2F(static_cast<float>(x), static_cast<float>(y - line.baseline)), layout.get(),
                           brush(fill, nullptr).get(), D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT);
}

void D2DCanvas::views(Tag) {}

} // namespace ngn::winui
