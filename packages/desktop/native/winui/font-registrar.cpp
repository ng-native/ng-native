#include "services.h"

#include "dwrite-text.h"

#include <atomic>
#include <map>
#include <mutex>
#include <stdexcept>
#include <vector>

namespace ngn::winui {

namespace {

std::mutex gMutex;
// Every face registered, by its file's path, and the collection made of them all.
std::map<std::wstring, RegisteredFont> gFonts;
std::vector<winrt::com_ptr<IDWriteFontFaceReference>> gFaces;
winrt::com_ptr<IDWriteFontCollection1> gCollection;
std::atomic<uint64_t> gAdded{0};

// A name of the set's only face: its English one, else the first it has.
std::string nameOf(IDWriteFontSet *set, DWRITE_FONT_PROPERTY_ID property) {
  BOOL exists = FALSE;
  winrt::com_ptr<IDWriteLocalizedStrings> names;
  if (FAILED(set->GetPropertyValues(0, property, &exists, names.put())) || !exists || !names) {
    return "";
  }
  UINT32 index = 0;
  BOOL found = FALSE;
  if (FAILED(names->FindLocaleName(L"en-us", &index, &found)) || !found) {
    index = 0;
  }
  UINT32 length = 0;
  if (names->GetCount() == 0 || FAILED(names->GetStringLength(index, &length))) {
    return "";
  }
  std::wstring name(length + 1, L'\0');
  if (FAILED(names->GetString(index, name.data(), length + 1))) {
    return "";
  }
  name.resize(length);
  return narrow(name);
}

class DWriteRegistrar final : public FontRegistrar {
 public:
  RegisteredFont registerFile(const std::string &path) override {
    auto wide = windowsPath(path);
    std::lock_guard lock(gMutex);
    // Registered before, by this process: it is there to use.
    if (auto found = gFonts.find(wide); found != gFonts.end()) {
      return found->second;
    }
    DWORD attributes = GetFileAttributesW(wide.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY)) {
      throw std::runtime_error("there is no such file");
    }
    IDWriteFactory3 *factory = dwriteFactory();
    winrt::com_ptr<IDWriteFontFile> file;
    BOOL supported = FALSE;
    DWRITE_FONT_FILE_TYPE fileType{};
    DWRITE_FONT_FACE_TYPE faceType{};
    UINT32 faces = 0;
    if (FAILED(factory->CreateFontFileReference(wide.c_str(), nullptr, file.put())) ||
        FAILED(file->Analyze(&supported, &fileType, &faceType, &faces)) || !supported || faces == 0) {
      throw std::runtime_error("the file is not a font DirectWrite reads");
    }
    winrt::com_ptr<IDWriteFontFaceReference> face;
    winrt::com_ptr<IDWriteFontSetBuilder> one;
    winrt::com_ptr<IDWriteFontSet> alone;
    if (FAILED(factory->CreateFontFaceReference(file.get(), 0, DWRITE_FONT_SIMULATIONS_NONE, face.put())) ||
        FAILED(factory->CreateFontSetBuilder(one.put())) || FAILED(one->AddFontFaceReference(face.get())) ||
        FAILED(one->CreateFontSet(alone.put()))) {
      throw std::runtime_error("the file is not a font DirectWrite reads");
    }
    // The family a weight-stretch-style collection, as appFontCollection is, groups it under.
    RegisteredFont font{.family = nameOf(alone.get(), DWRITE_FONT_PROPERTY_ID_WEIGHT_STRETCH_STYLE_FAMILY_NAME),
                        .postScriptName = nameOf(alone.get(), DWRITE_FONT_PROPERTY_ID_POSTSCRIPT_NAME)};
    if (font.family.empty()) {
      throw std::runtime_error("the file is not a font DirectWrite reads");
    }

    // A new collection of every face so far, which replaces the last only once it is whole.
    winrt::com_ptr<IDWriteFontSetBuilder> builder;
    winrt::com_ptr<IDWriteFontSet> set;
    winrt::com_ptr<IDWriteFontCollection1> collection;
    bool built = SUCCEEDED(factory->CreateFontSetBuilder(builder.put()));
    for (const auto &each : gFaces) {
      built = built && SUCCEEDED(builder->AddFontFaceReference(each.get()));
    }
    built = built && SUCCEEDED(builder->AddFontFaceReference(face.get())) && SUCCEEDED(builder->CreateFontSet(set.put())) &&
        SUCCEEDED(factory->CreateFontCollectionFromFontSet(set.get(), collection.put()));
    if (!built) {
      throw std::runtime_error("DirectWrite could not add the font to the app's fonts");
    }
    gFaces.push_back(face);
    gCollection = collection;
    gFonts[wide] = font;
    // GDI's text, for this process only, finds it too.
    AddFontResourceExW(wide.c_str(), FR_PRIVATE, nullptr);
    ++gAdded;
    return font;
  }
};

} // namespace

std::shared_ptr<FontRegistrar> makeFontRegistrar() {
  return std::make_shared<DWriteRegistrar>();
}

winrt::com_ptr<IDWriteFontCollection1> appFontCollection() {
  std::lock_guard lock(gMutex);
  return gCollection;
}

uint64_t appFontsAdded() {
  return gAdded;
}

} // namespace ngn::winui
