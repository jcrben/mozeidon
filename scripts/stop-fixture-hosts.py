"""Close only fixture hosts matching both the recorded PID and the copied executable."""
import os
from pathlib import Path
import select
import signal
import stat
import sys


def stop(exe, pid):
    try:
        fd = os.pidfd_open(pid)
    except ProcessLookupError:
        return
    try:
        proc = Path('/proc') / str(pid)
        if proc.stat().st_uid != os.getuid() or not (proc / 'exe').samefile(exe):
            raise RuntimeError('Refusing to stop an unrelated native host')
        sockets = {}
        for path in Path('/tmp').glob(f'mozeidon_native_app_{pid}_????????.sock'):
            info = path.lstat()
            if info.st_uid != os.getuid() or not stat.S_ISSOCK(info.st_mode):
                raise RuntimeError('Unexpected fixture socket type or owner')
            sockets[path] = (info.st_dev, info.st_ino)
        poll = select.poll()
        poll.register(fd, select.POLLIN)
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                signal.pidfd_send_signal(fd, sig)
            except ProcessLookupError:
                break
            if poll.poll(2000):
                break
        else:
            raise RuntimeError('Test native messaging host did not exit')
        for path, identity in sockets.items():
            try:
                info = path.lstat()
            except FileNotFoundError:
                continue
            if identity != (info.st_dev, info.st_ino):
                raise RuntimeError('Fixture socket changed during cleanup')
            path.unlink()
    finally:
        os.close(fd)


if __name__ == '__main__':
    executable = Path(sys.argv[1]).resolve(strict=True)
    if executable.name != 'mozeidon-native-app' or not executable.parent.name.startswith('bx-') or executable.parent.stat().st_mode & 0o077:
        raise RuntimeError('Expected the private test directory and its native host copy')
    for value in sys.argv[2:]:
        stop(executable, int(value))
