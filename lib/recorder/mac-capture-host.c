// RAG Screen Recorder.app's only binary. macOS grants Screen Recording to
// this app once (System Settings > Privacy & Security > Screen & System Audio
// Recording); every capture tool the gateway runs on the Mac starts as its
// child and inherits that grant, because the app is the process launchd
// started and so the one macOS holds responsible.
//
// Keep this file unchanged: a rebuilt binary has a new ad-hoc signature, and
// macOS then asks for the permission again. The tools it runs (the window
// recorder, ffmpeg) can change freely.
//
//   rag-capture-host <tool> [args...]
//
// <tool> is a bare name, run from the folder that holds the app
// (~/.rag/bin/<tool>), and only the names below. Signals are passed on, and
// the tool's exit status is the host's.

#include <errno.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>

extern char **environ;
static pid_t child = 0;
static const char *TOOLS[] = { "rag-window-recorder", "ffmpeg", "ffprobe", NULL };

static void forward(int sig) { if (child > 0) kill(child, sig); }

int main(int argc, char **argv) {
  if (argc < 2) { fprintf(stderr, "usage: rag-capture-host <tool> [args...]\n"); return 2; }
  int allowed = 0;
  for (int i = 0; TOOLS[i]; i++) if (strcmp(argv[1], TOOLS[i]) == 0) allowed = 1;
  if (!allowed) { fprintf(stderr, "rag-capture-host: '%s' is not a capture tool\n", argv[1]); return 2; }

  // <bin>/RAG Screen Recorder.app/Contents/MacOS/rag-capture-host -> <bin>/<tool>
  char self[PATH_MAX], real[PATH_MAX], tool[PATH_MAX];
  uint32_t size = sizeof(self);
  if (_NSGetExecutablePath(self, &size) != 0 || !realpath(self, real)) { fprintf(stderr, "rag-capture-host: cannot find itself\n"); return 1; }
  for (int up = 0; up < 4; up++) {
    char *slash = strrchr(real, '/');
    if (!slash || slash == real) { fprintf(stderr, "rag-capture-host: not inside its app bundle\n"); return 1; }
    *slash = '\0';
  }
  snprintf(tool, sizeof(tool), "%s/%s", real, argv[1]);

  signal(SIGTERM, forward);
  signal(SIGINT, forward);
  signal(SIGHUP, forward);
  argv[1] = tool;
  int err = posix_spawn(&child, tool, NULL, NULL, argv + 1, environ);
  if (err != 0) { fprintf(stderr, "rag-capture-host: cannot start %s: %s\n", tool, strerror(err)); return 127; }
  int status = 0;
  while (waitpid(child, &status, 0) < 0) if (errno != EINTR) return 1;
  return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}
