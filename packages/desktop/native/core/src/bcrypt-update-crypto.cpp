#include "ngn/bcrypt-update-crypto.h"

#include <windows.h>
#include <bcrypt.h>
#include <wincrypt.h>

#include <algorithm>
#include <cstring>
#include <optional>
#include <stdexcept>
#include <vector>

namespace ngn {

namespace {

bool succeeded(NTSTATUS status) {
  return status >= 0;
}

std::optional<std::string> sha256Of(const std::string &bytes) {
  BCRYPT_ALG_HANDLE provider = nullptr;
  if (!succeeded(BCryptOpenAlgorithmProvider(&provider, BCRYPT_SHA256_ALGORITHM, nullptr, 0))) {
    return std::nullopt;
  }
  std::string digest(32, '\0');
  BCRYPT_HASH_HANDLE hash = nullptr;
  bool hashed = succeeded(BCryptCreateHash(provider, &hash, nullptr, 0, nullptr, 0, 0));
  // Fed in pieces a ULONG holds.
  constexpr size_t chunk = size_t{1} << 30;
  for (size_t at = 0; hashed && at < bytes.size(); at += chunk) {
    hashed = succeeded(BCryptHashData(hash, reinterpret_cast<PUCHAR>(const_cast<char *>(bytes.data() + at)),
                                      static_cast<ULONG>(std::min(chunk, bytes.size() - at)), 0));
  }
  hashed = hashed && succeeded(BCryptFinishHash(hash, reinterpret_cast<PUCHAR>(digest.data()), 32, 0));
  if (hash) {
    BCryptDestroyHash(hash);
  }
  BCryptCloseAlgorithmProvider(provider, 0);
  return hashed ? std::optional(digest) : std::nullopt;
}

// The DER of the PEM's first certificate, or nothing for text that has none.
std::optional<std::vector<BYTE>> derOf(const std::string &pem) {
  if (pem.empty() || pem.size() > 0xFFFFFFFF) {
    return std::nullopt;
  }
  DWORD size = 0;
  auto length = static_cast<DWORD>(pem.size());
  if (!CryptStringToBinaryA(pem.data(), length, CRYPT_STRING_BASE64HEADER, nullptr, &size, nullptr, nullptr) || size == 0) {
    return std::nullopt;
  }
  std::vector<BYTE> der(size);
  if (!CryptStringToBinaryA(pem.data(), length, CRYPT_STRING_BASE64HEADER, der.data(), &size, nullptr, nullptr)) {
    return std::nullopt;
  }
  der.resize(size);
  return der;
}

class BCryptUpdateCrypto final : public UpdateCrypto {
 public:
  std::string sha256(const std::string &bytes) override {
    auto digest = sha256Of(bytes);
    if (!digest) {
      throw std::runtime_error("BCrypt could not hash with SHA-256");
    }
    return *digest;
  }

  bool verifyRsaSha256(const std::string &certificatePem, const std::string &data, const std::string &signature) override {
    if (signature.empty() || signature.size() > 0xFFFFFFFF) {
      return false;
    }
    auto der = derOf(certificatePem);
    if (!der) {
      return false;
    }
    PCCERT_CONTEXT certificate =
        CertCreateCertificateContext(X509_ASN_ENCODING | PKCS_7_ASN_ENCODING, der->data(), static_cast<DWORD>(der->size()));
    if (!certificate) {
      return false;
    }
    bool valid = false;
    auto &key = certificate->pCertInfo->SubjectPublicKeyInfo;
    // RSASSA-PKCS1-v1_5 only, as the protocol's `rsa-v1_5-sha256` and macOS's check have it: a
    // certificate for another kind of key verifies nothing.
    BCRYPT_KEY_HANDLE publicKey = nullptr;
    if (key.Algorithm.pszObjId && std::strcmp(key.Algorithm.pszObjId, szOID_RSA_RSA) == 0 &&
        CryptImportPublicKeyInfoEx2(X509_ASN_ENCODING, &key, 0, nullptr, &publicKey)) {
      auto digest = sha256Of(data);
      BCRYPT_PKCS1_PADDING_INFO padding{BCRYPT_SHA256_ALGORITHM};
      valid = digest &&
          succeeded(BCryptVerifySignature(publicKey, &padding, reinterpret_cast<PUCHAR>(digest->data()), 32,
                                          reinterpret_cast<PUCHAR>(const_cast<char *>(signature.data())),
                                          static_cast<ULONG>(signature.size()), BCRYPT_PAD_PKCS1));
      BCryptDestroyKey(publicKey);
    }
    CertFreeCertificateContext(certificate);
    return valid;
  }
};

} // namespace

std::shared_ptr<UpdateCrypto> makeBCryptUpdateCrypto() {
  return std::make_shared<BCryptUpdateCrypto>();
}

} // namespace ngn
