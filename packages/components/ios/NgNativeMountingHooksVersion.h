// Whether the React Native that is running is one NgNativeMounting's hooks were checked against.
// They replace methods of React Native's iOS views and read their instance variables, which any
// release may change, so on any other release they leave React Native's methods alone. Takes what
// `RCTGetReactNativeVersion()` answers; header only, so it runs without React Native.
#pragma once

#import <Foundation/Foundation.h>

// The minor versions of React Native 0.x checked, by reading their sources.
inline BOOL NgNativeMountingHooksFit(NSDictionary *version)
{
  id major = version[@"major"];
  id minor = version[@"minor"];
  if (![major isKindOfClass:[NSNumber class]] || ![minor isKindOfClass:[NSNumber class]]) {
    return NO;
  }
  return [major integerValue] == 0 && [minor integerValue] == 88;
}
