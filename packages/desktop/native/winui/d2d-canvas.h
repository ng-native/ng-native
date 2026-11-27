// The core's SvgCanvas over a Direct2D device context, as cairo-canvas.h is for the GTK backend: what
// draws an svg (svg.h) into a view's surface. Paths, fills and strokes in a colour or a gradient,
// transforms, clips (to a path or a stroke's outline), opacity layers and text in DirectWrite. Masks,
// patterns, filters and images draw their content plainly for now.
#pragma once

#include "ngn/svg.h"

#include <d2d1_3.h>
#include <winrt/base.h>

#include <vector>

namespace ngn::winui {

class D2DCanvas final : public SvgCanvas {
 public:
  explicit D2DCanvas(ID2D1DeviceContext *context);
  ~D2DCanvas() override;

  void save() override;
  void restore() override;
  void concat(const SvgMatrix &matrix) override;
  void clip(const SvgPath &path, bool evenOdd) override;
  void fill(const SvgPath &path, bool evenOdd, const SvgPaint &paint) override;
  void stroke(const SvgPath &path, const SvgStroke &stroke, const SvgPaint &paint) override;
  void beginLayer(double opacity) override;
  void endLayer() override;
  void beginMask(bool alpha) override;
  void endMask() override;
  void endMasked() override;
  void clipToStroke(const SvgPath &path, const SvgStroke &stroke) override;
  void pattern(const SvgPatternTile &tile, double opacity, const std::function<void(SvgCanvas &)> &drawTile) override;
  void beginFilter(const SvgFilter &filter) override;
  void endFilter() override;
  void image(const std::string &uri, const SvgRect &rect, const std::string &align, int meetOrSlice, double opacity) override;
  double measureText(const std::string &text, double fontSize, const std::string &fontFamily, const std::string &fontWeight) override;
  std::vector<SvgGlyphCluster> glyphClusters(
      const std::string &text, double fontSize, const std::string &fontFamily, const std::string &fontWeight) override;
  void glyphCluster(const SvgGlyphCluster &cluster, double x, double y, const SvgPaint &fill) override;
  void text(
      const std::string &text,
      double x,
      double y,
      double fontSize,
      const std::string &fontFamily,
      const std::string &fontWeight,
      const SvgPaint &fill) override;
  void views(Tag view) override;

 private:
  struct State {
    D2D1_MATRIX_3X2_F transform;
    // The layers this state pushed (clips and opacity), popped when it is restored.
    int layers{0};
  };
  winrt::com_ptr<ID2D1PathGeometry> geometry(const SvgPath &path, bool evenOdd) const;
  winrt::com_ptr<ID2D1Brush> brush(const SvgPaint &paint, const winrt::com_ptr<ID2D1Geometry> &bounds) const;
  winrt::com_ptr<ID2D1StrokeStyle> strokeStyle(const SvgStroke &stroke) const;
  void pushLayer(ID2D1Geometry *mask, float opacity);

  ID2D1DeviceContext *context_;
  winrt::com_ptr<ID2D1Factory> factory_;
  std::vector<State> states_;
  int layers_{0};
  // The layers each beginLayer opened, for its endLayer.
  std::vector<int> opened_;
};

} // namespace ngn::winui
