// expo-print on Windows (the core's printing.h), over WebView2: a WebView2 kept hidden in the front
// window loads the HTML, the PDF (Edge's own viewer) or a page holding the image or a picture of a
// window, and shows Windows' print dialog for it, or writes the HTML to a PDF at the page's size.
// The dialog is not modal to the app, so a print answers as it shows, not as it closes, and the
// orientation is the dialog's to choose.
#pragma once

#include "ngn/printing.h"

#undef GetCurrentTime
#include <winrt/Microsoft.UI.Xaml.Controls.h>
#include <winrt/Microsoft.UI.Xaml.h>

#include <functional>
#include <memory>
#include <string>

namespace ngn::winui {

struct PrintHooks {
  // Queues a task on the UI thread.
  std::function<void(std::function<void()>)> runOnUiThread;
  // The panel the hidden WebView2 goes in: the front window's. Null for none.
  std::function<winrt::Microsoft::UI::Xaml::Controls::Panel()> hostPanel;
  // What the window on a surface shows, for a picture of it. Null for none.
  std::function<winrt::Microsoft::UI::Xaml::UIElement(facebook::react::SurfaceId)> windowContent;
  // A folder for the pages and pictures a print loads.
  std::string scratch;
};

std::shared_ptr<PrintSystem> makePrintSystem(PrintHooks hooks);

} // namespace ngn::winui
