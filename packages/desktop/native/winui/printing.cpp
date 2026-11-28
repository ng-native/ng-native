#include "printing.h"

#include "ngn/file-system.h"

#include <winrt/Microsoft.UI.Xaml.Media.Imaging.h>
#include <winrt/Microsoft.Web.WebView2.Core.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Storage.Streams.h>
#include <winrt/Windows.Storage.h>

#include <atomic>
#include <filesystem>
#include <fstream>
#include <sstream>

namespace ngn::winui {

namespace {

namespace xaml = winrt::Microsoft::UI::Xaml;
namespace controls = winrt::Microsoft::UI::Xaml::Controls;
namespace web = winrt::Microsoft::Web::WebView2::Core;

bool writeFile(const std::filesystem::path &path, const std::string &bytes) {
  std::error_code ignored;
  std::filesystem::create_directories(path.parent_path(), ignored);
  std::ofstream out(path, std::ios::binary);
  out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
  return static_cast<bool>(out);
}

// The pages a PDF holds: its page objects, which are `/Type /Page` and not `/Type /Pages`.
int pdfPages(const std::filesystem::path &path) {
  std::ifstream in(path, std::ios::binary);
  std::stringstream text;
  text << in.rdbuf();
  std::string pdf = text.str();
  int pages = 0;
  for (size_t at = pdf.find("/Type"); at != std::string::npos; at = pdf.find("/Type", at + 5)) {
    size_t name = pdf.find_first_not_of(" \r\n\t", at + 5);
    if (name != std::string::npos && pdf.compare(name, 5, "/Page") == 0 && (name + 5 >= pdf.size() || pdf[name + 5] != 's')) {
      ++pages;
    }
  }
  return pages;
}

std::string imagePage(const std::string &file) {
  return "<!doctype html><meta charset=utf-8><style>html,body{margin:0}img{display:block;max-width:100%;max-height:100vh;"
         "margin:auto}</style><img src=\"" +
         file + "\">";
}

class WebPrinter final : public PrintSystem, public std::enable_shared_from_this<WebPrinter> {
 public:
  explicit WebPrinter(PrintHooks hooks) : hooks_(std::move(hooks)) {}

  void print(Document document, bool, std::function<void(const std::string &)> done) override {
    auto self = shared_from_this();
    hooks_.runOnUiThread([self, document = std::move(document), done = std::move(done)]() mutable {
      self->printDocument(std::move(document), std::move(done));
    });
  }

  void printWindow(facebook::react::SurfaceId surface, bool, std::function<void(const std::string &)> done) override {
    auto self = shared_from_this();
    hooks_.runOnUiThread([self, surface, done = std::move(done)]() mutable { self->printPicture(surface, std::move(done)); });
  }

  void renderPdf(std::string html, PageSetup page, std::string path, std::function<void(int, const std::string &)> done) override {
    auto self = shared_from_this();
    hooks_.runOnUiThread([self, html = std::move(html), page, path = std::move(path), done = std::move(done)]() mutable {
      self->writePdf(std::move(html), page, std::move(path), std::move(done));
    });
  }

 private:
  // A page to load: HTML to load as it is, or a file to navigate to.
  struct Load {
    std::optional<std::string> html;
    std::string uri;
  };

  // The hidden WebView2, made in the front window the first time and kept for the dialog it shows.
  winrt::Windows::Foundation::IAsyncOperation<bool> ready() {
    if (!view_) {
      auto panel = hooks_.hostPanel ? hooks_.hostPanel() : nullptr;
      if (!panel) {
        failure_ = "no window is open to print from";
        co_return false;
      }
      view_ = controls::WebView2();
      view_.Width(1);
      view_.Height(1);
      view_.Opacity(0);
      view_.IsHitTestVisible(false);
      panel.Children().Append(view_);
    }
    try {
      co_await view_.EnsureCoreWebView2Async();
    } catch (const winrt::hresult_error &e) {
      failure_ = "WebView2 did not start: " + winrt::to_string(e.message());
      co_return false;
    }
    co_return static_cast<bool>(view_.CoreWebView2());
  }

  // Loads `load`, then runs `then` with whether it loaded.
  winrt::fire_and_forget open(Load load, std::function<void(bool)> then) {
    auto self = shared_from_this();
    if (!co_await ready()) {
      then(false);
      co_return;
    }
    auto core = view_.CoreWebView2();
    auto token = std::make_shared<winrt::event_token>();
    *token = core.NavigationCompleted([self, token, then](const web::CoreWebView2 &sender, const web::CoreWebView2NavigationCompletedEventArgs &args) {
      sender.NavigationCompleted(*token);
      if (!args.IsSuccess()) {
        self->failure_ = "WebView2 could not load it (" + std::to_string(static_cast<int>(args.WebErrorStatus())) + ")";
      }
      then(args.IsSuccess());
    });
    if (load.html) {
      core.NavigateToString(winrt::to_hstring(*load.html));
    } else {
      core.Navigate(winrt::to_hstring(load.uri));
    }
  }

  void showDialog(Load load, std::function<void(const std::string &)> done) {
    auto self = shared_from_this();
    open(std::move(load), [self, done](bool loaded) {
      if (!loaded) {
        done("The document could not be loaded to print: " + self->failure_);
        return;
      }
      self->view_.CoreWebView2().ShowPrintUI(web::CoreWebView2PrintDialogKind::System);
      done("");
    });
  }

  // A file of its own in the scratch folder, for this print.
  std::filesystem::path scratchFile(const std::string &extension) {
    // Windows' separators: a StorageFolder refuses `/`.
    return (std::filesystem::u8path(hooks_.scratch) / ("print-" + std::to_string(++count_) + extension)).make_preferred();
  }

  void printDocument(Document document, std::function<void(const std::string &)> done) {
    if (document.kind == Document::Kind::Html) {
      showDialog({.html = std::move(document.content)}, std::move(done));
      return;
    }
    auto file = scratchFile(document.kind == Document::Kind::Pdf ? ".pdf" : ".img");
    if (!writeFile(file, document.content)) {
      done("The document could not be saved to print");
      return;
    }
    if (document.kind == Document::Kind::Pdf) {
      showDialog({.uri = fileUri(pathText(file))}, std::move(done));
      return;
    }
    // An image on a page of its own, beside it, which a page loaded from a file may show.
    auto page = scratchFile(".html");
    writeFile(page, imagePage(winrt::to_string(file.filename().wstring())));
    showDialog({.uri = fileUri(pathText(page))}, std::move(done));
  }

  winrt::fire_and_forget printPicture(facebook::react::SurfaceId surface, std::function<void(const std::string &)> done) {
    auto self = shared_from_this();
    auto content = hooks_.windowContent ? hooks_.windowContent(surface) : nullptr;
    if (!content) {
      done("No window shows that surface");
      co_return;
    }
    auto picture = scratchFile(".png");
    try {
      xaml::Media::Imaging::RenderTargetBitmap bitmap;
      co_await bitmap.RenderAsync(content);
      auto pixels = co_await bitmap.GetPixelsAsync();
      std::error_code ignored;
      std::filesystem::create_directories(picture.parent_path(), ignored);
      auto folder = co_await winrt::Windows::Storage::StorageFolder::GetFolderFromPathAsync(picture.parent_path().wstring());
      auto file = co_await folder.CreateFileAsync(picture.filename().wstring(), winrt::Windows::Storage::CreationCollisionOption::ReplaceExisting);
      auto stream = co_await file.OpenAsync(winrt::Windows::Storage::FileAccessMode::ReadWrite);
      namespace imaging = winrt::Windows::Graphics::Imaging;
      auto encoder = co_await imaging::BitmapEncoder::CreateAsync(imaging::BitmapEncoder::PngEncoderId(), stream);
      encoder.SetPixelData(imaging::BitmapPixelFormat::Bgra8, imaging::BitmapAlphaMode::Premultiplied, bitmap.PixelWidth(), bitmap.PixelHeight(), 96,
                           96, winrt::array_view<uint8_t const>(pixels.data(), pixels.data() + pixels.Length()));
      co_await encoder.FlushAsync();
      stream.Close();
    } catch (const winrt::hresult_error &e) {
      done("The window could not be pictured: " + winrt::to_string(e.message()));
      co_return;
    }
    auto page = scratchFile(".html");
    writeFile(page, imagePage(winrt::to_string(picture.filename().wstring())));
    showDialog({.uri = fileUri(pathText(page))}, std::move(done));
  }

  void writePdf(std::string html, PageSetup page, std::string path, std::function<void(int, const std::string &)> done) {
    auto self = shared_from_this();
    open({.html = std::move(html)}, [self, page, path, done](bool loaded) { self->savePdf(loaded, page, path, done); });
  }

  winrt::fire_and_forget savePdf(bool loaded, PageSetup page, std::string path, std::function<void(int, const std::string &)> done) {
    auto self = shared_from_this();
    if (!loaded) {
      done(0, "The HTML could not be loaded: " + failure_);
      co_return;
    }
    auto core = view_.CoreWebView2();
    auto settings = core.Environment().CreatePrintSettings();
    // WebView2 takes inches, the page points.
    settings.PageWidth(page.width / 72);
    settings.PageHeight(page.height / 72);
    settings.MarginLeft(page.left / 72);
    settings.MarginTop(page.top / 72);
    settings.MarginRight(page.right / 72);
    settings.MarginBottom(page.bottom / 72);
    settings.ShouldPrintBackgrounds(true);
    auto file = std::filesystem::u8path(path);
    std::error_code ignored;
    std::filesystem::create_directories(file.parent_path(), ignored);
    bool written = false;
    try {
      written = co_await core.PrintToPdfAsync(file.wstring(), settings);
    } catch (const winrt::hresult_error &) {
    }
    if (!written) {
      done(0, "The PDF could not be written");
      co_return;
    }
    done(pdfPages(file), "");
  }

  PrintHooks hooks_;
  controls::WebView2 view_{nullptr};
  // Why the last load failed.
  std::string failure_;
  std::atomic<int> count_{0};
};

} // namespace

std::shared_ptr<PrintSystem> makePrintSystem(PrintHooks hooks) {
  return std::make_shared<WebPrinter>(std::move(hooks));
}

} // namespace ngn::winui
