# The Windows App SDK for the WinUI backend: C++/WinRT's projection of the Windows SDK's metadata
# and the App SDK's (WinUI 3, windowing, composition, the App SDK's own APIs), generated into the
# build by cppwinrt.exe, and the App SDK's headers and import libraries, from the NuGet packages
# fetch.mjs pins (WINDOWS_NUGET) under ${NGN_SOURCES}/nuget.
#
# The App SDK's runtime is the framework package Windows installs (Microsoft.WindowsAppRuntime.2),
# which the host bootstraps at launch (MddBootstrapInitialize2), as an unpackaged app does; a
# packaged app depends on it instead.
#
#   ngn_winrt    the projection's headers, the App SDK's, and the libraries a WinRT caller links
#   NGN_WINAPPSDK_MAJORMINOR, NGN_WEBVIEW2_DIR
set(_nuget ${NGN_SOURCES}/nuget)
foreach(package microsoft.windows.cppwinrt microsoft.windowsappsdk.foundation microsoft.windowsappsdk.winui
    microsoft.windowsappsdk.interactiveexperiences microsoft.web.webview2)
  if(NOT IS_DIRECTORY ${_nuget}/${package})
    message(FATAL_ERROR "${_nuget} has no ${package}; build through scripts/build.mjs")
  endif()
endforeach()
if(NOT DEFINED ENV{WindowsSdkDir} OR NOT DEFINED ENV{WindowsSDKVersion})
  message(FATAL_ERROR "The Windows SDK is not in the environment; build through scripts/build.mjs, which sets it")
endif()

# The App SDK release the host bootstraps: 2.7, matching the pinned packages.
set(NGN_WINAPPSDK_MAJORMINOR 0x00020007)
set(NGN_WEBVIEW2_DIR ${_nuget}/microsoft.web.webview2)

file(GLOB _winmds
    ${_nuget}/microsoft.windowsappsdk.foundation/metadata/*.winmd
    ${_nuget}/microsoft.windowsappsdk.winui/metadata/*.winmd
    ${_nuget}/microsoft.windowsappsdk.interactiveexperiences/metadata/10.0.18362.0/*.winmd
    ${_nuget}/microsoft.web.webview2/lib/Microsoft.Web.WebView2.Core.winmd)
set(_projection ${CMAKE_BINARY_DIR}/winrt)
set(_cppwinrt ${_nuget}/microsoft.windows.cppwinrt/bin/cppwinrt.exe)
string(REGEX REPLACE "\\\\$" "" _sdk_version "$ENV{WindowsSDKVersion}")
# Generated at configure time, once per set of inputs: every source includes the projection, so it
# must exist before the first compile is scheduled.
string(SHA256 _projection_key "${_cppwinrt};${_sdk_version};${_winmds}")
if(NOT EXISTS ${_projection}/key.txt OR NOT EXISTS ${_projection}/winrt/base.h)
  set(_projection_stale TRUE)
else()
  file(READ ${_projection}/key.txt _projection_had)
  if(NOT _projection_had STREQUAL _projection_key)
    set(_projection_stale TRUE)
  endif()
endif()
if(_projection_stale)
  message(STATUS "Generating the C++/WinRT projection (Windows SDK ${_sdk_version}, Windows App SDK)")
  file(REMOVE_RECURSE ${_projection})
  set(_inputs)
  foreach(winmd ${_winmds})
    list(APPEND _inputs -input ${winmd})
  endforeach()
  execute_process(
      COMMAND ${_cppwinrt} -input ${_sdk_version} ${_inputs} -output ${_projection}
      RESULT_VARIABLE _result
      OUTPUT_VARIABLE _output
      ERROR_VARIABLE _output)
  if(NOT _result EQUAL 0)
    message(FATAL_ERROR "cppwinrt failed:\n${_output}")
  endif()
  file(WRITE ${_projection}/key.txt "${_projection_key}")
endif()

add_library(ngn_winrt INTERFACE)
target_include_directories(ngn_winrt SYSTEM INTERFACE
    ${_projection}
    ${_nuget}/microsoft.windowsappsdk.foundation/include
    ${_nuget}/microsoft.windowsappsdk.winui/include
    ${_nuget}/microsoft.windowsappsdk.interactiveexperiences/include
    ${NGN_WEBVIEW2_DIR}/build/native/include)
if(CMAKE_SYSTEM_PROCESSOR MATCHES "ARM64|arm64|aarch64" OR CMAKE_CXX_COMPILER_TARGET MATCHES "^aarch64")
  set(_arch arm64)
else()
  set(_arch x64)
endif()
target_link_libraries(ngn_winrt INTERFACE
    ${_nuget}/microsoft.windowsappsdk.foundation/lib/native/${_arch}/Microsoft.WindowsAppRuntime.Bootstrap.lib
    ${_nuget}/microsoft.windowsappsdk.foundation/lib/native/${_arch}/Microsoft.WindowsAppRuntime.lib
    ${_nuget}/microsoft.windowsappsdk.interactiveexperiences/lib/native/${_arch}/Microsoft.UI.Dispatching.lib
    windowsapp runtimeobject)
target_compile_definitions(ngn_winrt INTERFACE
    WINDOWSAPPSDK_RELEASE_MAJORMINOR=${NGN_WINAPPSDK_MAJORMINOR}
    # C++/WinRT under clang-cl: its coroutines are C++20's, and it needs no MSVC-only intrinsics.
    WINRT_LEAN_AND_MEAN)
# The bootstrapper's DLL, which goes beside the executable.
set(NGN_WINAPPSDK_BOOTSTRAP_DLL ${_nuget}/microsoft.windowsappsdk.foundation/runtimes/win-${_arch}/native/Microsoft.WindowsAppRuntime.Bootstrap.dll)
