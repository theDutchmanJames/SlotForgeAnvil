// How much memory the engine is using, for the stats op, and how much there is.
#include <cstdint>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <psapi.h>
#else
#include <sys/resource.h>
#include <unistd.h>
#include <cstdio>
#endif

namespace anvil {

// Current and peak memory in bytes (resident set / working set).
void memoryUse(uint64_t& now, uint64_t& peak) {
  now = peak = 0;
#ifdef _WIN32
  PROCESS_MEMORY_COUNTERS pmc;
  if (GetProcessMemoryInfo(GetCurrentProcess(), &pmc, sizeof pmc)) {
    now = pmc.WorkingSetSize;
    peak = pmc.PeakWorkingSetSize;
  }
#else
  struct rusage ru;
  if (getrusage(RUSAGE_SELF, &ru) == 0) {
#ifdef __APPLE__
    peak = uint64_t(ru.ru_maxrss);  // bytes on macOS
#else
    peak = uint64_t(ru.ru_maxrss) * 1024;  // kilobytes on Linux
#endif
  }
  if (std::FILE* f = std::fopen("/proc/self/statm", "r")) {
    unsigned long size = 0, resident = 0;
    if (std::fscanf(f, "%lu %lu", &size, &resident) == 2)
      now = uint64_t(resident) * uint64_t(sysconf(_SC_PAGESIZE));
    std::fclose(f);
  }
  if (!now) now = peak;
#endif
}

// All the memory this computer has, in bytes.
uint64_t memoryOfComputer() {
#ifdef _WIN32
  MEMORYSTATUSEX all;
  all.dwLength = sizeof all;
  return GlobalMemoryStatusEx(&all) ? all.ullTotalPhys : 0;
#else
  const long pages = sysconf(_SC_PHYS_PAGES), size = sysconf(_SC_PAGESIZE);
  return pages > 0 && size > 0 ? uint64_t(pages) * uint64_t(size) : 0;
#endif
}

}  // namespace anvil
