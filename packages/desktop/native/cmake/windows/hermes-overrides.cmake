# Included into Hermes's own build on Windows (CMAKE_PROJECT_INCLUDE, from build-hermes.mjs).
# Hermes turns -Werror=undef on for its own directories, and its LLVM support headers test
# __GNUC__, which clang-cl leaves undefined. A directory's compile options come after
# CMAKE_CXX_FLAGS on the command line, so this wins over the flag Hermes appends. C and C++ only:
# Boost.Context's MASM sources take no such flag.
add_compile_options($<$<COMPILE_LANGUAGE:C,CXX>:-Wno-error=undef>)

# Hermes picks a target's exceptions with clang's -fexceptions and -fno-exceptions, which clang-cl
# ignores, and takes /EHsc out of CMAKE_CXX_FLAGS: its targets that throw (JSI, the API the host
# calls) would build with none. Every C++ target takes exceptions, as the throwing ones need.
add_compile_options($<$<COMPILE_LANGUAGE:CXX>:/EHsc>)
