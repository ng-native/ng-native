// The layout a paragraph draws (text-box.h): chosen by the box's height when the slack in its
// width would break other lines than measure did.
#include "ngn/text-box.h"

#include <doctest/doctest.h>

#include <vector>

namespace {

struct FakeLayout {
  struct {
    double width, height;
  } size;
  // The width it was laid out at.
  double at;
};

// A paragraph of one line `natural` wide and 17 high, which wraps to two when it does not fit.
struct Paragraph {
  double natural;
  std::vector<double> asked{};

  FakeLayout draw(double width, double height) {
    return ngn::layoutTextForBox(width, height, [this](double at) {
      asked.push_back(at);
      bool fits = natural <= at;
      return FakeLayout{{fits ? natural : natural * 0.6, fits ? 17.0 : 34.0}, at};
    });
  }
};

} // namespace

TEST_CASE("Text a fraction wider than its box draws the two lines the box was measured for") {
  Paragraph text{200.3};
  CHECK(text.draw(200, 34).size.height == 34);
}

TEST_CASE("Text measured to fit a box Yoga then rounded down still draws on one line") {
  Paragraph text{200.3};
  CHECK(text.draw(200, 17).size.height == 17);
  CHECK(text.asked == std::vector<double>{200.5});
}

TEST_CASE("Text that wrapped in a box Yoga then rounded up draws the two lines") {
  // Measured at 199.9, where it did not fit; the box is 200, where it would.
  Paragraph text{199.95};
  CHECK(text.draw(200, 34).at == 199.5);
}

TEST_CASE("A box whose height is its own is laid out once when no line reaches the slack") {
  Paragraph text{150};
  CHECK(text.draw(200, 40).size.height == 17);
  CHECK(text.asked.size() == 1);
}

TEST_CASE("A box whose height matches no layout keeps the layout with the slack") {
  Paragraph text{200.3};
  CHECK(text.draw(200, 20).at == 200.5);
}
