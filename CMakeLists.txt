cmake_minimum_required(VERSION 3.16)
project(probabilistic_filters LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()
set(CMAKE_CXX_FLAGS_RELEASE "-O3 -DNDEBUG")
set(CMAKE_C_FLAGS_RELEASE "-O3 -DNDEBUG")
option(NATIVE "Optimizuj za procesor na kojem se kompajlira (-march=native)" ON)
if(NATIVE)
  add_compile_options(-march=native)
endif()

# Naše implementacije su header-only biblioteka.
add_library(filters INTERFACE)
target_include_directories(filters INTERFACE include)
set(WARNINGS -Wall -Wextra -Wpedantic)

add_executable(tests tests/test_filters.cpp)
target_link_libraries(tests PRIVATE filters)
target_compile_options(tests PRIVATE ${WARNINGS})

add_executable(benchmark src/benchmark.cpp)
target_link_libraries(benchmark PRIVATE filters)
target_compile_options(benchmark PRIVATE ${WARNINGS})

add_executable(demo src/demo_words.cpp)
target_link_libraries(demo PRIVATE filters)
target_compile_options(demo PRIVATE ${WARNINGS})

# Poređenje sa referentnim implementacijama autora (third_party/).
option(WITH_REFERENCE "Izgradi poređenje sa referentnim implementacijama" ON)
if(WITH_REFERENCE)
  add_executable(compare_reference src/compare_reference.cpp
                 third_party/cuckoofilter/src/hashutil.cc)
  target_link_libraries(compare_reference PRIVATE filters)
  target_compile_options(compare_reference PRIVATE ${WARNINGS})
  # tuđi kod kompajliramo bez upozorenja
  set_source_files_properties(third_party/cuckoofilter/src/hashutil.cc PROPERTIES COMPILE_OPTIONS -w)
  target_include_directories(compare_reference SYSTEM PRIVATE
    third_party/xor_singleheader/include
    third_party/cuckoofilter/src
    third_party/fastfilter_bloom)
  find_package(OpenSSL REQUIRED)  # potrebno samo za hashutil.cc iz cuckoofilter
  target_link_libraries(compare_reference PRIVATE OpenSSL::Crypto)
endif()

enable_testing()
add_test(NAME filters_tests COMMAND tests)
