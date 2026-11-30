# React Native's C++ core: ReactCommon from the installed react-native package (RN_DIR) and
# ReactCxxPlatform from the matching git tag in the cache.
#
# Two sets. The renderer set (Fabric, Yoga, the components, TurboModule plumbing) is toolkit-free
# and needs no JavaScript engine: the core and its tests build on it alone, on any OS. The runtime
# set adds Hermes, the JSI executor and ReactCxxPlatform's ReactHost, for a host that runs a bundle.
#
# The directory list (the transitive closure of what ReactHost needs), the iOS TextInput variant,
# and dropping the stub TextLayoutManager.cpp follow Basalt
# 0.2.9's ReactNativeCore.cmake (MIT, Copyright (c) 2026 Vince Vella), which mirrors Fantom.

set(REACT_COMMON_DIR ${RN_DIR}/ReactCommon)
set(REACT_ANDROID_DIR ${RN_DIR}/ReactAndroid)
set(REACT_CXX_PLATFORM_DIR ${NGN_SOURCES}/react-native/packages/react-native/ReactCxxPlatform)

include(${REACT_COMMON_DIR}/cmake-utils/internal/react-native-platform-selector.cmake)

# The shim's view traits replace the cxx platform's (shim/view-platform), so they come first; they
# read the core's desktop props.
include_directories(BEFORE SYSTEM
    ${CMAKE_CURRENT_LIST_DIR}/../shim/view-platform
    ${CMAKE_CURRENT_LIST_DIR}/../shim/text-platform
    ${CMAKE_CURRENT_LIST_DIR}/../core/include)
include_directories(SYSTEM
    ${REACT_COMMON_DIR}/react/renderer/graphics/platform/cxx
    ${REACT_COMMON_DIR}/react/renderer/components/view/platform/cxx
    ${REACT_COMMON_DIR}/react/renderer/textlayoutmanager/platform/cxx
    ${REACT_COMMON_DIR}/react/renderer/imagemanager/platform/cxx
    ${REACT_COMMON_DIR}/react/utils/platform/cxx
    ${REACT_COMMON_DIR}/runtimeexecutor/platform/cxx
    ${REACT_CXX_PLATFORM_DIR})

set(RN_RENDERER_DIRS
    callinvoker cxxreact devtoolsruntimesettings jserrorhandler jsiexecutor
    jsinspector-modern jsinspector-modern/cdp jsinspector-modern/network
    jsinspector-modern/tracing jsitooling logger oscompat react/bridging react/cxxstableapi
    react/debug react/featureflags react/nativemodule/core react/nativemodule/defaults
    react/nativemodule/devtoolsruntimesettings react/nativemodule/dom
    react/nativemodule/featureflags react/nativemodule/idlecallbacks
    react/nativemodule/intersectionobserver react/nativemodule/microtasks
    react/nativemodule/mutationobserver react/nativemodule/resizeobserver
    react/nativemodule/viewtransition react/nativemodule/webperformance
    react/performance/cdpmetrics react/performance/timeline react/renderer/animated
    react/renderer/animationbackend react/renderer/attributedstring react/renderer/bridging
    react/renderer/componentregistry react/renderer/componentregistry/native
    react/renderer/components/image react/renderer/components/legacyviewmanagerinterop
    react/renderer/components/modal react/renderer/components/root
    react/renderer/components/scrollview react/renderer/components/text
    react/renderer/components/view react/renderer/consistency react/renderer/core
    react/renderer/css react/renderer/debug react/renderer/dom react/renderer/graphics
    react/renderer/imagemanager react/renderer/leakchecker react/renderer/mapbuffer
    react/renderer/mounting react/renderer/observers/events
    react/renderer/observers/intersection react/renderer/observers/mutation
    react/renderer/observers/resize react/renderer/runtimescheduler react/renderer/scheduler
    react/renderer/telemetry react/renderer/textlayoutmanager react/renderer/uimanager
    react/renderer/uimanager/consistency react/renderer/viewtransition react/timing react/utils
    reactperflogger runtimeexecutor yoga)
set(RN_RUNTIME_DIRS hermes/executor hermes/inspector-modern react/runtime react/runtime/hermes)

set(rn_dirs ${RN_RENDERER_DIRS})
if(NGN_WITH_RUNTIME)
  list(APPEND rn_dirs ${RN_RUNTIME_DIRS})
endif()
foreach(dir ${rn_dirs})
  if(NOT EXISTS ${REACT_COMMON_DIR}/${dir}/CMakeLists.txt)
    message(FATAL_ERROR "react-native has no ReactCommon/${dir}: the directory list needs updating")
  endif()
  add_subdirectory(${REACT_COMMON_DIR}/${dir} ReactCommon/${dir})
endforeach()
add_library(yoga ALIAS yogacore)

# PointerHoverTracker::getLatestNode answers a raw pointer to the newest clone of a hovered node
# and lets go of the shared_ptr it came from. Only the tree's current revision then owns the node,
# so a commit from another thread frees it while its leave event is still being dispatched, and
# the read of its props crashes (#2020). The build compiles a copy that keeps those clones until
# the tracker's next event; the patterns must match, or the build stops.
set(_pht_dir ${REACT_COMMON_DIR}/react/renderer/uimanager)
file(READ ${_pht_dir}/PointerHoverTracker.cpp _pht)
set(_pht_using "using EventPath = PointerHoverTracker::EventPath;")
set(_pht_latest "auto newestTarget = uiManager.getNewestCloneOfShadowNode(node);\n    return newestTarget.get();")
set(_pht_old "void PointerHoverTracker::markAsOld() {")
foreach(_pht_from IN ITEMS "${_pht_using}" "${_pht_latest}" "${_pht_old}")
  string(FIND "${_pht}" "${_pht_from}" _pht_at)
  if(_pht_at EQUAL -1)
    message(FATAL_ERROR "PointerHoverTracker.cpp no longer reads as cmake/react-native.cmake expects: ${_pht_from}")
  endif()
endforeach()
# Pointer events are processed on the JavaScript thread, one at a time: the clones of one event are
# done with by the time the next marks its tracker old.
string(REPLACE "${_pht_using}"
    "${_pht_using}\n\nstatic thread_local std::vector<std::shared_ptr<const ShadowNode>> ngnLatestNodes;" _pht "${_pht}")
string(REPLACE "${_pht_latest}"
    "auto newestTarget = uiManager.getNewestCloneOfShadowNode(node);\n    if (newestTarget != nullptr) {\n      ngnLatestNodes.push_back(newestTarget);\n    }\n    return newestTarget.get();" _pht "${_pht}")
string(REPLACE "${_pht_old}" "${_pht_old}\n  ngnLatestNodes.clear();" _pht "${_pht}")
file(WRITE ${CMAKE_BINARY_DIR}/generated/PointerHoverTracker.cpp.in "${_pht}")
configure_file(${CMAKE_BINARY_DIR}/generated/PointerHoverTracker.cpp.in ${CMAKE_BINARY_DIR}/generated/PointerHoverTracker.cpp COPYONLY)
get_target_property(_phts react_renderer_uimanager SOURCES)
list(FILTER _phts EXCLUDE REGEX "/uimanager/PointerHoverTracker.cpp$")
list(APPEND _phts ${CMAKE_BINARY_DIR}/generated/PointerHoverTracker.cpp)
set_target_properties(react_renderer_uimanager PROPERTIES SOURCES "${_phts}")
target_include_directories(react_renderer_uimanager PRIVATE ${_pht_dir})

# The core implements TextLayoutManager (src/text-layout-manager.cpp) over a backend's
# TextMeasurer, so React Native's stub leaves the build and its header stays.
get_target_property(_tlm react_renderer_textlayoutmanager SOURCES)
list(FILTER _tlm EXCLUDE REGEX "platform/cxx/react/renderer/textlayoutmanager/TextLayoutManager.cpp$")
set_target_properties(react_renderer_textlayoutmanager PROPERTIES SOURCES "${_tlm}")
# Its header is the shim's (shim/text-platform), which declares measureLines, in front of the cxx
# platform's for the target and each one that links it (ParagraphShadowNode's). A directory of its
# own changes their compile commands, so a build or a compiler cache from before it compiles again.
foreach(_property INCLUDE_DIRECTORIES INTERFACE_INCLUDE_DIRECTORIES)
  get_target_property(_dirs react_renderer_textlayoutmanager ${_property})
  set_target_properties(react_renderer_textlayoutmanager PROPERTIES
      ${_property} "${CMAKE_CURRENT_LIST_DIR}/../shim/text-platform;${_dirs}")
endforeach()

# The paragraph props are the shim's too (shim/paragraph-platform), which carry the desktop props
# beside React Native's: in front of the cxx platform's for rrc_text and each target that links it,
# as above. A directory of its own, for the same reason.
foreach(_property INCLUDE_DIRECTORIES INTERFACE_INCLUDE_DIRECTORIES)
  get_target_property(_dirs rrc_text ${_property})
  set_target_properties(rrc_text PROPERTIES
      ${_property} "${CMAKE_CURRENT_LIST_DIR}/../shim/paragraph-platform;${_dirs}")
endforeach()

# React Native's component codegen (FBReactNativeSpec), generated by scripts/fetch.sh.
set(CODEGEN_DIR ${NGN_SOURCES}/codegen)
file(GLOB codegen_SRC CONFIGURE_DEPENDS ${CODEGEN_DIR}/react/renderer/components/FBReactNativeSpec/*.cpp)
add_library(react_codegen_rncore OBJECT ${codegen_SRC})
target_include_directories(react_codegen_rncore SYSTEM PUBLIC ${CODEGEN_DIR}
    ${CODEGEN_DIR}/react/renderer/components/FBReactNativeSpec ${CODEGEN_DIR}/react/renderer/components)
target_link_libraries(react_codegen_rncore jsi react_nativemodule_core rrc_view)
target_compile_options(react_codegen_rncore PRIVATE -fexceptions -frtti)

# TextInput from React Native's iOS variant: portable C++ (Android's needs fbjni).
set(TI ${REACT_COMMON_DIR}/react/renderer/components/textinput)
file(GLOB ti_SRC ${TI}/*.cpp ${TI}/platform/ios/react/renderer/components/iostextinput/*.cpp)
add_library(rn_textinput OBJECT ${ti_SRC})
target_include_directories(rn_textinput SYSTEM PUBLIC ${TI} ${TI}/platform/ios ${REACT_COMMON_DIR})
target_link_libraries(rn_textinput glog folly_runtime jsi react_debug react_renderer_attributedstring
    react_renderer_componentregistry react_renderer_core react_renderer_graphics
    react_renderer_imagemanager react_renderer_mounting react_renderer_textlayoutmanager
    react_renderer_uimanager react_utils rrc_image rrc_text rrc_view yoga)
target_compile_options(rn_textinput PRIVATE -fexceptions -frtti -Wno-unknown-pragmas)

# jsi, which React Native's own CMakeLists makes a shared library (Android's layout). Here it is
# an object library like the rest, so it links in statically.
file(GLOB jsi_SRC CONFIGURE_DEPENDS ${REACT_COMMON_DIR}/jsi/jsi/*.cpp)
add_library(jsi OBJECT ${jsi_SRC})
target_include_directories(jsi PUBLIC ${REACT_COMMON_DIR}/jsi)
target_link_libraries(jsi folly_runtime glog)

if(NGN_WITH_RUNTIME)
  foreach(dir coremodules devsupport http io logging nativemodule profiling renderer/scheduler
              renderer/uimanager runtime threading utils)
    add_subdirectory(${REACT_CXX_PLATFORM_DIR}/react/${dir} ReactCxxPlatform/${dir})
  endforeach()
  # The core's src/dev-server-helper.cpp replaces upstream's, which hard-codes `android` as the
  # bundle's and the HMR client's platform. Its header stays.
  get_target_property(_dsh react_cxx_platform_react_devsupport SOURCES)
  list(FILTER _dsh EXCLUDE REGEX "/devsupport/DevServerHelper.cpp$")
  set_target_properties(react_cxx_platform_react_devsupport PROPERTIES SOURCES "${_dsh}")

  # ReactHost makes its Scheduler with no animation delegate, so layout animations (and the
  # engine's transitions of sizes and places, which rely on them) do nothing. The build compiles a
  # copy that makes it through the core's ngn::makeScheduler (ngn/layout-animations.h), with React
  # Native's LayoutAnimationDriver; the pattern must match, or the build stops.
  set(_rh_src ${REACT_CXX_PLATFORM_DIR}/react/runtime/ReactHost.cpp)
  file(READ ${_rh_src} _rh)
  set(_rh_from "std::make_unique<Scheduler>(toolbox, nullptr, schedulerDelegate.get());")
  string(FIND "${_rh}" "${_rh_from}" _rh_at)
  if(_rh_at EQUAL -1)
    message(FATAL_ERROR "ReactHost.cpp no longer makes its Scheduler as cmake/react-native.cmake expects")
  endif()
  string(REPLACE "${_rh_from}" "ngn::makeScheduler(toolbox, schedulerDelegate.get());" _rh "${_rh}")
  # Its own reload rebuilds the instance with nothing holding off the UI thread's surface calls, so
  # it goes to the core's Runtime::reload instead (ngn/host-reload.h), and never runs: a host with no
  # route is one the runtime is still making or already tearing down.
  set(_rh_reload "void ReactHost::reloadReactInstance() {")
  string(FIND "${_rh}" "${_rh_reload}" _rh_at)
  if(_rh_at EQUAL -1)
    message(FATAL_ERROR "ReactHost.cpp no longer reloads in reloadReactInstance as cmake/react-native.cmake expects")
  endif()
  string(REPLACE "${_rh_reload}" "${_rh_reload}\n  ngn::reloadThroughRoute(this);\n  return;" _rh "${_rh}")
  string(REPLACE "#include \"ReactHost.h\"" "#include \"ReactHost.h\"\n#include \"ngn/host-reload.h\"\n#include \"ngn/layout-animations.h\"" _rh "${_rh}")
  file(WRITE ${CMAKE_BINARY_DIR}/generated/ReactHost.cpp.in "${_rh}")
  configure_file(${CMAKE_BINARY_DIR}/generated/ReactHost.cpp.in ${CMAKE_BINARY_DIR}/generated/ReactHost.cpp COPYONLY)
  get_target_property(_rhs react_cxx_platform_react_runtime SOURCES)
  list(FILTER _rhs EXCLUDE REGEX "/runtime/ReactHost.cpp$")
  list(APPEND _rhs ${CMAKE_BINARY_DIR}/generated/ReactHost.cpp)
  set_target_properties(react_cxx_platform_react_runtime PROPERTIES SOURCES "${_rhs}")
  target_include_directories(react_cxx_platform_react_runtime PRIVATE ${REACT_CXX_PLATFORM_DIR}/react/runtime
      ${CMAKE_CURRENT_SOURCE_DIR}/core/include)
endif()

# React Native's layout animation driver, an object library like the rest (its own CMakeLists
# makes a static library that wants Android's glog_init).
file(GLOB animations_SRC CONFIGURE_DEPENDS ${REACT_COMMON_DIR}/react/renderer/animations/*.cpp)
add_library(rn_animations OBJECT ${animations_SRC})
target_link_libraries(rn_animations folly_runtime glog jsi react_debug react_renderer_componentregistry
    react_renderer_core react_renderer_debug react_renderer_graphics react_renderer_mounting
    react_renderer_uimanager rrc_view yoga)

# Every React Native object library, as one static archive: a binary takes only the objects it
# references, so the core tests link without Hermes even though some objects mention it.
function(ngn_collect_targets dir out)
  get_property(ts DIRECTORY ${dir} PROPERTY BUILDSYSTEM_TARGETS)
  get_property(subs DIRECTORY ${dir} PROPERTY SUBDIRECTORIES)
  foreach(s ${subs})
    ngn_collect_targets(${s} sub)
    list(APPEND ts ${sub})
  endforeach()
  set(${out} ${ts} PARENT_SCOPE)
endfunction()
ngn_collect_targets(${CMAKE_CURRENT_SOURCE_DIR} _all_targets)
set(RN_OBJECT_LIBRARIES)
foreach(t ${_all_targets})
  get_target_property(type ${t} TYPE)
  if(type STREQUAL "OBJECT_LIBRARY")
    list(APPEND RN_OBJECT_LIBRARIES ${t})
    target_compile_options(${t} PRIVATE -include cstdint -w)
  endif()
endforeach()
target_compile_options(yogacore PRIVATE -include cstdint -w)

add_library(react_native STATIC)
# Linked directly, an object library's objects go into the archive, and its include directories,
# definitions and link dependencies carry on to whatever links the archive.
target_link_libraries(react_native PUBLIC ${RN_OBJECT_LIBRARIES})
target_link_libraries(react_native PUBLIC yogacore folly_runtime glog fmt double-conversion boost fast_float)
# The modal component is a static library upstream, not an object library.
target_link_libraries(react_native PUBLIC rrc_modal)
target_compile_options(rrc_modal PRIVATE -include cstdint -w)
