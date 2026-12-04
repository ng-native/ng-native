// proctree: memory, CPU and wakeups of an app's whole process family on macOS.
//
//   proctree mem <pid>            one line per process, `<pid> <footprint bytes> <name>`, then
//                                 `total <bytes>`
//   proctree idle <pid> <secs>    `cpu <percent>` and `wakeups <per second>`, summed over the family
//   proctree exec <path> [args]   become <path> (same pid, same stdio), responsible for itself
//
// The family is the process, its descendants, and every process macOS holds it responsible for.
// The last part matters for web views: WKWebView's WebContent, GPU and Networking processes are XPC
// services that launchd starts, so they are not children of the app, but the app is their
// responsible process. Leaving them out would make a Tauri app look smaller than it is, and the
// same goes for Electron's helpers if they were ever started that way.
//
// A process started from a terminal or Node is not responsible for itself: its responsible process
// is the terminal app, and so are its web view's XPC services. `exec` mode disclaims that, so the
// app under test is responsible for itself and its helpers point back at it. The harness starts
// every macOS app through it.
//
// Memory is phys_footprint, the number Activity Monitor's Memory column and `footprint` show.
#include <libproc.h>
#include <spawn.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

// Exported by libsystem (libquarantine), not in a public header.
extern int responsibility_get_pid_responsible_for_pid(pid_t pid);
extern int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *attrs, int disclaim);
extern char **environ;

#define MAX_PIDS 4096

static int family(pid_t root, pid_t *out) {
  pid_t all[MAX_PIDS];
  int bytes = proc_listpids(PROC_ALL_PIDS, 0, all, sizeof(all));
  int count = bytes / (int)sizeof(pid_t);
  int n = 0;
  out[n++] = root;
  // Grow the set until it stops growing: a descendant's child, or a helper's child.
  for (int changed = 1; changed;) {
    changed = 0;
    for (int i = 0; i < count; i++) {
      pid_t pid = all[i];
      if (pid <= 0) continue;
      int seen = 0;
      for (int j = 0; j < n; j++) if (out[j] == pid) { seen = 1; break; }
      if (seen) continue;
      struct proc_bsdshortinfo info;
      int ppid = -1;
      if (proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &info, sizeof(info)) == sizeof(info))
        ppid = (int)info.pbsi_ppid;
      int responsible = responsibility_get_pid_responsible_for_pid(pid);
      for (int j = 0; j < n; j++) {
        if (ppid == out[j] || (responsible == root && pid != root)) {
          out[n++] = pid;
          changed = 1;
          break;
        }
      }
      if (n >= MAX_PIDS) return n;
    }
  }
  return n;
}

static int usage(pid_t pid, struct rusage_info_v4 *ri) {
  return proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)ri);
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: proctree mem <pid> | proctree idle <pid> <seconds>\n");
    return 2;
  }
  if (strcmp(argv[1], "exec") == 0) {
    posix_spawnattr_t attrs;
    posix_spawnattr_init(&attrs);
    responsibility_spawnattrs_setdisclaim(&attrs, 1);
    posix_spawnattr_setflags(&attrs, POSIX_SPAWN_SETEXEC);
    pid_t pid;
    int error = posix_spawn(&pid, argv[2], NULL, &attrs, argv + 2, environ);
    fprintf(stderr, "proctree: could not exec %s: %s\n", argv[2], strerror(error));
    return 1;
  }
  pid_t root = atoi(argv[2]);
  if (root <= 0) return 2;
  pid_t pids[MAX_PIDS];
  int n = family(root, pids);

  if (strcmp(argv[1], "mem") == 0) {
    unsigned long long total = 0;
    for (int i = 0; i < n; i++) {
      struct rusage_info_v4 ri;
      if (usage(pids[i], &ri)) continue;
      char name[PROC_PIDPATHINFO_MAXSIZE] = "?";
      proc_name(pids[i], name, sizeof(name));
      printf("%d %llu %s\n", pids[i], ri.ri_phys_footprint, name);
      total += ri.ri_phys_footprint;
    }
    printf("total %llu\n", total);
    return 0;
  }

  if (strcmp(argv[1], "idle") == 0 && argc >= 4) {
    int secs = atoi(argv[3]);
    if (secs <= 0) return 2;
    static struct rusage_info_v4 a[MAX_PIDS], b[MAX_PIDS];
    int ok[MAX_PIDS];
    for (int i = 0; i < n; i++) ok[i] = usage(pids[i], &a[i]) == 0;
    sleep(secs);
    mach_timebase_info_data_t tb;
    mach_timebase_info(&tb);
    double ns = 0, wakeups = 0;
    for (int i = 0; i < n; i++) {
      if (!ok[i] || usage(pids[i], &b[i])) continue;
      ns += ((b[i].ri_user_time + b[i].ri_system_time) - (a[i].ri_user_time + a[i].ri_system_time)) *
            (double)tb.numer / tb.denom;
      wakeups += (double)(b[i].ri_interrupt_wkups - a[i].ri_interrupt_wkups) +
                 (double)(b[i].ri_pkg_idle_wkups - a[i].ri_pkg_idle_wkups);
    }
    printf("processes %d\n", n);
    printf("cpu %.3f\n", ns / 1e9 / secs * 100);
    printf("wakeups %.2f\n", wakeups / secs);
    return 0;
  }
  return 2;
}
