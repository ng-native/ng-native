#include "services.h"

#include <bcrypt.h>

#include <algorithm>
#include <map>
#include <mutex>
#include <stdexcept>

namespace ngn::winui {

namespace {

// Each algorithm's provider, opened once and kept for the process: a provider is safe to hash with
// from any thread.
BCRYPT_ALG_HANDLE providerOf(const wchar_t *algorithm) {
  static std::mutex mutex;
  static std::map<std::wstring, BCRYPT_ALG_HANDLE> providers;
  std::lock_guard lock(mutex);
  auto found = providers.find(algorithm);
  if (found != providers.end()) {
    return found->second;
  }
  BCRYPT_ALG_HANDLE provider = nullptr;
  if (BCryptOpenAlgorithmProvider(&provider, algorithm, nullptr, 0) != 0) {
    return nullptr;
  }
  providers[algorithm] = provider;
  return provider;
}

class BCryptSource final : public CryptoSource {
 public:
  std::optional<std::string> digest(const std::string &algorithm, const std::string &bytes) override {
    static const std::map<std::string, const wchar_t *> algorithms{
        {"SHA-1", BCRYPT_SHA1_ALGORITHM}, {"SHA-256", BCRYPT_SHA256_ALGORITHM}, {"SHA-384", BCRYPT_SHA384_ALGORITHM},
        {"SHA-512", BCRYPT_SHA512_ALGORITHM}, {"MD2", BCRYPT_MD2_ALGORITHM}, {"MD4", BCRYPT_MD4_ALGORITHM},
        {"MD5", BCRYPT_MD5_ALGORITHM}};
    auto name = algorithms.find(algorithm);
    if (name == algorithms.end()) {
      return std::nullopt;
    }
    BCRYPT_ALG_HANDLE provider = providerOf(name->second);
    DWORD length = 0, written = 0;
    BCRYPT_HASH_HANDLE hash = nullptr;
    if (!provider ||
        BCryptGetProperty(provider, BCRYPT_HASH_LENGTH, reinterpret_cast<PUCHAR>(&length), sizeof length, &written, 0) != 0 ||
        BCryptCreateHash(provider, &hash, nullptr, 0, nullptr, 0, 0) != 0) {
      throw std::runtime_error("Crypto: Windows could not hash with " + algorithm);
    }
    // Fed in pieces a ULONG holds.
    constexpr size_t chunk = size_t{1} << 30;
    bool hashed = true;
    for (size_t at = 0; hashed && at < bytes.size(); at += chunk) {
      hashed = BCryptHashData(hash, reinterpret_cast<PUCHAR>(const_cast<char *>(bytes.data() + at)),
                              static_cast<ULONG>(std::min(chunk, bytes.size() - at)), 0) == 0;
    }
    std::string out(length, '\0');
    hashed = hashed && BCryptFinishHash(hash, reinterpret_cast<PUCHAR>(out.data()), length, 0) == 0;
    BCryptDestroyHash(hash);
    if (!hashed) {
      throw std::runtime_error("Crypto: Windows could not hash with " + algorithm);
    }
    return out;
  }

  std::string randomBytes(size_t count) override {
    std::string out(count, '\0');
    constexpr size_t chunk = size_t{1} << 30;
    for (size_t at = 0; at < count; at += chunk) {
      if (BCryptGenRandom(nullptr, reinterpret_cast<PUCHAR>(out.data() + at), static_cast<ULONG>(std::min(chunk, count - at)),
                          BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
        throw std::runtime_error("Crypto: the system's secure random source failed");
      }
    }
    return out;
  }
};

} // namespace

std::shared_ptr<CryptoSource> makeCryptoSource() {
  return std::make_shared<BCryptSource>();
}

} // namespace ngn::winui
