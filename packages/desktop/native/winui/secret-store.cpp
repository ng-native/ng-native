#include "services.h"

#include "dwrite-text.h"

#include <wincred.h>

#include <stdexcept>

namespace ngn::winui {

namespace {

std::string escaped(const std::string &part) {
  std::string out;
  for (char c : part) {
    if (c == '%') {
      out += "%25";
    } else if (c == '/') {
      out += "%2F";
    } else {
      out += c;
    }
  }
  return out;
}

[[noreturn]] void fail(const char *doing, DWORD error) {
  wchar_t *message = nullptr;
  FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, error, 0,
                 reinterpret_cast<LPWSTR>(&message), 0, nullptr);
  std::string reason = message ? narrow(message) : "error " + std::to_string(error);
  LocalFree(message);
  while (!reason.empty() && (reason.back() == '\n' || reason.back() == '\r' || reason.back() == ' ')) {
    reason.pop_back();
  }
  throw std::runtime_error(std::string("Credential Manager could not ") + doing + " the secret: " + reason);
}

class CredentialStore final : public SecretStore {
 public:
  explicit CredentialStore(std::string appId) : appId_(std::move(appId)) {}

  std::optional<std::string> get(const std::string &service, const std::string &key) override {
    auto target = secretTarget(appId_, service, key);
    PCREDENTIALW credential = nullptr;
    if (!CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &credential)) {
      DWORD error = GetLastError();
      if (error == ERROR_NOT_FOUND) {
        return std::nullopt;
      }
      fail("read", error);
    }
    std::string value(reinterpret_cast<const char *>(credential->CredentialBlob), credential->CredentialBlobSize);
    CredFree(credential);
    return value;
  }

  void set(const std::string &service, const std::string &key, const std::string &value) override {
    if (value.size() > CRED_MAX_CREDENTIAL_BLOB_SIZE) {
      throw std::runtime_error("Credential Manager keeps " + std::to_string(CRED_MAX_CREDENTIAL_BLOB_SIZE) +
                               " bytes a secret at most; this one is " + std::to_string(value.size()));
    }
    auto target = secretTarget(appId_, service, key);
    auto user = widen(key);
    CREDENTIALW credential{};
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = target.data();
    credential.UserName = user.data();
    credential.CredentialBlobSize = static_cast<DWORD>(value.size());
    credential.CredentialBlob = reinterpret_cast<LPBYTE>(const_cast<char *>(value.data()));
    // This user on this machine: a secret never roams to another one.
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
    if (!CredWriteW(&credential, 0)) {
      fail("save", GetLastError());
    }
  }

  void remove(const std::string &service, const std::string &key) override {
    auto target = secretTarget(appId_, service, key);
    if (!CredDeleteW(target.c_str(), CRED_TYPE_GENERIC, 0)) {
      DWORD error = GetLastError();
      if (error != ERROR_NOT_FOUND) {
        fail("remove", error);
      }
    }
  }

 private:
  std::string appId_;
};

} // namespace

std::wstring secretTarget(const std::string &appId, const std::string &service, const std::string &key) {
  // SecureStore's default service is the app's id, which the name already starts with.
  if (service.empty() || service == appId) {
    return widen(appId + "/" + escaped(key));
  }
  return widen(appId + "/" + escaped(service) + "/" + escaped(key));
}

std::shared_ptr<SecretStore> makeSecretStore(const std::string &appId) {
  return std::make_shared<CredentialStore>(appId);
}

} // namespace ngn::winui
