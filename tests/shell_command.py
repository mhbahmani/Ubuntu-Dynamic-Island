"""Build native Shell commands without assuming X11 is compiled in."""
import os
import signal
import subprocess
import time


EXTENSION_UUID = 'ubuntu-island@mhbahmani.github.io'
CRASH_MARKERS = ('JS ERROR', 'Clutter:ERROR', 'Bail out!')


def crash_lines(log, stopped_at=None):
    """Crash markers in a Shell log, ignoring Shell's own teardown noise.

    Everything logged before the harness began stopping Shell (`stopped_at`, a
    length of `log`) counts. Later, Shell destroys its UI while its D-Bus
    services exit in no fixed order; GNOME 48's calendar, for example, can
    throw "layout is null" when evolution-data-server vanishes after the
    calendar was destroyed. Such errors only count when their trace involves
    the extension.
    """
    found = []
    blocks = log.split('\n\n')
    offset = 0
    for block in blocks:
        start, offset = offset, offset + len(block) + 2
        if not any(marker in block for marker in CRASH_MARKERS):
            continue
        if stopped_at is None or start < stopped_at or EXTENSION_UUID in block:
            found.extend(line for line in block.splitlines() if any(marker in line for marker in CRASH_MARKERS))
    return found


def stop_process_group(process, grace=5):
    """Stop a session started with start_new_session and wait for all of it.

    Waiting only for the leader lets Shell children keep writing into TMPDIR
    while the caller (or the CI harness) removes it.
    """
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            break
        deadline = time.monotonic() + grace
        while time.monotonic() < deadline:
            process.poll()
            try:
                os.killpg(process.pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        else:
            continue
        break
    try:
        process.wait(timeout=grace)
    except subprocess.TimeoutExpired:
        pass


def shell_command(mode, display, *, headless, size, test_animations=False):
    help_text = subprocess.check_output(['gnome-shell', '--help'], text=True, timeout=10)
    backend = '--headless' if headless else ('--devkit' if '--devkit' in help_text else '--nested')
    if backend not in help_text:
        raise RuntimeError(f'This GNOME Shell does not provide {backend}')
    command = ['dbus-run-session', '--', 'gnome-shell', backend, '--wayland',
               f'--wayland-display={display}', f'--mode={mode}']
    # Newer Mutter builds can omit Xwayland entirely (and this option with it).
    if '--no-x11' in help_text:
        command.append('--no-x11')
    # Shell normally inhibits animations on llvmpipe. Its test flag bypasses
    # that renderer heuristic while leaving the desktop preference effective.
    if test_animations and '--force-animations' in help_text:
        command.append('--force-animations')
    if headless:
        command.append(f'--virtual-monitor={size}')
    return command
