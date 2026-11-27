// The Expo Updates client's hash and signature check (updates.h) on Windows, which has no system
// OpenSSL: CNG's BCrypt for the hash and the RSA check, and CryptoAPI's certificate calls to read
// the PEM certificate's key. Toolkit-free.
#pragma once

#include "ngn/updates.h"

#include <memory>

namespace ngn {

std::shared_ptr<UpdateCrypto> makeBCryptUpdateCrypto();

} // namespace ngn
