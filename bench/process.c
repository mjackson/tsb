// Measure the native compiler process only. Node orchestrates and verifies
// builds outside this interval. Compiler output must be empty on success.
#include <errno.h>
#include <inttypes.h>
#include <spawn.h>
#include <stdio.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;

static int64_t nanos(struct timespec t) {
    return (int64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

static int64_t micros(struct timeval t) {
    return (int64_t)t.tv_sec * 1000000 + t.tv_usec;
}

int main(int argc, char **argv) {
    if (argc < 2) return 1;
    struct timespec start, stop;
    struct rusage usage;
    pid_t child;
    int status;
    if (clock_gettime(CLOCK_MONOTONIC, &start)) return 1;
    int error = posix_spawn(&child, argv[1], NULL, NULL, argv + 1, environ);
    if (error) {
        errno = error;
        perror("posix_spawn");
        return 1;
    }
    while (wait4(child, &status, 0, &usage) < 0) {
        if (errno != EINTR) return 1;
    }
    if (clock_gettime(CLOCK_MONOTONIC, &stop)) return 1;
    if (!WIFEXITED(status) || WEXITSTATUS(status)) return 1;
    int64_t rss = usage.ru_maxrss;
#ifdef __linux__
    rss *= 1024;
#elif !defined(__APPLE__)
#error "Check ru_maxrss units for this host"
#endif
    printf("{\"ns\":%" PRId64 ",\"userUs\":%" PRId64 ",\"sysUs\":%" PRId64
           ",\"rssBytes\":%" PRId64 ",\"majorFaults\":%ld,\"minorFaults\":%ld,"
           "\"inBlocks\":%ld,\"outBlocks\":%ld}\n",
           nanos(stop) - nanos(start), micros(usage.ru_utime), micros(usage.ru_stime),
           rss, usage.ru_majflt, usage.ru_minflt, usage.ru_inblock, usage.ru_oublock);
    return 0;
}
