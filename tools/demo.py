"""Offline macOS demo. All data, including messages, expires when the window quits."""
import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time

SOURCE = Path(__file__).resolve().parents[1]
PROFILE = """
(version 1)
(allow default)
(deny network-outbound (remote ip "*:*"))
(deny file-read* file-write* (subpath (param "USER_HOME")))
(deny mach-lookup (global-name "com.apple.securityd")
                  (global-name "com.apple.securityd.xpc")
                  (global-name "com.apple.SecurityServer"))
"""


def wait_for(process, path):
    for _ in range(400):
        if process.poll() is not None:
            raise RuntimeError(f"{process.pid} exited before creating {path.name}")
        if path.is_socket():
            return
        time.sleep(.05)
    raise TimeoutError(path)


def stop(process):
    if process is not None and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def run(root, options):
    home, tools = root / "app", root / "bin"
    mod, project = home / "mods/workbench", root / "project"
    for name in ("run", "tmp", "state", "config", "bin", "project"):
        (root / name).mkdir(mode=0o700)
    for name in ("node", "herdr-core", "herdr-app"):
        binary = getattr(options, name.replace("-", "_"))
        shutil.copyfile(Path(binary).resolve(strict=True), tools / name)
        (tools / name).chmod(0o700)
    (tools / "hc").symlink_to("herdr-core")
    shutil.copytree(SOURCE / "mods" / "workbench", mod)
    for name in ("ledger.mjs", "ledger-auth.mjs", "ledger-index.mjs", "ledger-n2.mjs", "room.mjs"):
        shutil.copyfile(SOURCE / "core" / name, mod / name)
    sock = root / "run/core.sock"
    env = dict(HOME=root, ZDOTDIR=root, CFFIXED_USER_HOME=root, TMPDIR=root / "tmp",
               XDG_CONFIG_HOME=root / "config", XDG_STATE_HOME=root / "state",
               XDG_CACHE_HOME=root / "cache", XDG_RUNTIME_DIR=root / "run",
               HC_SESSION="test-" + root.name, HC_SOCKET=sock, SHELL="/bin/zsh",
               HERDR_APP_ID="local.workbench.demo", HERDR_APP_HOME=home,
               HERDR_CORE_DIRS=tools, HERDR_TELEMETRY="0", DO_NOT_TRACK="1",
               HERDR_CHECK_DIRECT=str(os.getpid()), HC_LAUNCHD_DIRECT=str(os.getpid()),
               PATH=f"{tools}:/usr/bin:/bin:/usr/sbin:/sbin", LANG="en_US.UTF-8")
    (home / "shared.json").write_text('{"frame.welcomed":"skip"}')
    (home / "settings.json").write_text(json.dumps(dict(
        telemetry=False, updates="off", core=str(tools / "herdr-core"))))
    prefix = ["/usr/bin/sandbox-exec", "-D", "USER_HOME=" + str(Path.home()), "-p", PROFILE]

    def call(*args):
        result = subprocess.run([*prefix, *args], cwd=project, env=env, stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=35, text=True)
        if result.returncode:
            raise RuntimeError(f"{args[0]} exited {result.returncode}: {result.stderr[:700]} {result.stdout[:400]}")
        return result.stdout.strip()

    def launch(*args):
        return subprocess.Popen([*prefix, *args], cwd=project, env=env)

    def command(action, **params):
        return json.loads(call("herdr-app", "do", action, json.dumps(params)))

    version = call("herdr-app", "--version").split()[-1]
    (home / "update-notes.json").write_text(json.dumps(dict(last_run=version)))
    # Keep relative panel imports available even when the staging list only copied main.js.
    for asset in ("locale.mjs", "product.mjs"):
        destination = mod / asset
        if not destination.is_file():
            destination.write_bytes((Path(__file__).resolve().parents[1] / "mods" / "workbench" / asset).read_bytes())
    call("node", mod / "room.mjs", "demo", home / "workbench-data")
    server, window = None, None
    try:
        server = launch("herdr-core", "serve")
        wait_for(server, sock)
        print(call("herdr-app", "check", mod), flush=True)
        if json.loads(call("hc", "--json", "ls"))["terminals"]:
            raise RuntimeError("Expected an empty private session")
        window = launch("herdr-app")
        wait_for(window, home / "herdr-app.sock")
        call("herdr-app", "status")
        time.sleep(.4)
        command("space.new", folder=str(project), name="Workbench")
        tab = command("tab.new", mod="workbench", name="协作记录", props={"task": "export", "project": "demo", "viewer": "reviewer"})
        print("本地演示已打开。仅用虚构数据，按 ⌘Q 退出后清除本次消息。", flush=True)
        if options.smoke:
            time.sleep(1.8)
            status = json.loads(call("herdr-app", "status"))
            if status["errors"] or status["tab"] != tab["tab"]:
                raise RuntimeError(str(status)[:500])
            call("herdr-app", "shot", root / "panel.png")
            with Path(options.smoke).open("xb") as output:
                output.write((root / "panel.png").read_bytes())
            command("app.quit")
            window.wait(timeout=8)
        elif window.wait():
            raise RuntimeError("Herdr exited unexpectedly")
    finally:
        stop(window)
        try:
            if server and server.poll() is None and sock.is_socket():
                for item in json.loads(call("hc", "--json", "ls"))["terminals"]:
                    if item["state"] != "finished":
                        call("hc", "--json", "kill", item["address"])
                call("hc", "--json", "server", "stop")
                server.wait(timeout=6)
        finally:
            stop(server)


def interrupted(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node", default=shutil.which("node"), required=not shutil.which("node"))
    parser.add_argument("--herdr-app", required=True)
    parser.add_argument("--herdr-core", required=True)
    parser.add_argument("--smoke", metavar="NEW_PNG")
    opts = parser.parse_args()
    for sig in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, interrupted)
    with tempfile.TemporaryDirectory(prefix="wb-demo-", dir="/private/var/tmp") as scratch:
        print(scratch, flush=True)
        run(Path(scratch), opts)
    print("临时目录已清除。")
