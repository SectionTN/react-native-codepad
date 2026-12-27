// The pod's Swift sees the core's C API through this public header; the package imports CodepadCore instead.
#include "codepad.h"

// The language pods read this module's C++ interface, which names a type that no generated public header includes.
#ifdef __cplusplus
#include <NitroModules/ArrayBufferHolder.hpp>
#endif
