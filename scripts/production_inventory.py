"""Compare the three Actions bundles using the existing deploy account. Never read .env."""
import hashlib
import json
from pathlib import Path
import re
import sys
import subprocess

ROOT = Path("/data/d4u_medusal/releases")
LINK = Path("/var/www/d4u_medusa")
TAG = re.compile(r"\d{8}-([0-9a-f]{7,12})-r[1-9]\d*")
MARKER = ".d4u-revision.json"
APPS = ("backend", "web", "admin")
NEXT = {
    "web": ("src/invoice-routes.mjs", "src/lib/preview-orders-path.ts", "src/lib/site-assets.ts"),
    "admin": ("src/lib/base-path.ts",),
}
# The starting point is a mixed release. Unselected services are hard-linked unchanged.
LEGACY = {
    "backend": ("9f07159830a7a72927229c074a6b0dad0358216c",
                "f81a5baec965451419c23ed7f8cfe084cad43843ac12310280abf8c958e5184c", "2a3cdabe8af67faf4160396b0af7df505dc8cc153a2946257174b2a981977264"),
    "web": ("eaff41b37805e40129df761df424aa639bece998",
            "aefd286ac215a34060b14569a01873ab2b908f52e3779333129718e8842724b0",
            "4b970a80fc5d84352326a5e184baeca73f5f6b6c2a674ac5745fac0eb90cafae"),
    "admin": ("01010b31ca9e4c30297ac20ea937e80a35baabba", "b5b404ff0b0518d1eb9b6d22924de0ef41a3a64f8a336e83dec93b655ee910a0", None),
}


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def digest(path):
    require(path.is_file() and path.resolve() == path, "Missing or linked release file")
    return content_digest(path, path.read_bytes())


def content_digest(path, data):
    if path.name == "LICENSE" or path.suffix.lower() in (
            ".txt", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".json", ".svg", ".html", ".sql"):
        data = data.replace(b"\r\n", b"\n")
        if path.suffix in (".ts", ".tsx"):
            data = data.rstrip(b"\n") + b"\n"
    return hashlib.sha256(data).hexdigest()


def measure(root, app, legacy_admin=False, workspace=False):
    folder = root / "apps" / app
    require(folder.resolve(strict=True) == folder, "Unexpected app path")
    sources, builds = {}, {}
    names = ["package.json", "package-lock.json"]
    trees = ["public"]
    if app == "backend":
        names += ["medusa-config.ts", "instrumentation.ts", "tsconfig.json"]
        trees += ["src", "assets", "scripts", ".medusa/server"]
    else:
        names += ["next.config.ts", *NEXT[app]]
        if not legacy_admin:
            trees += [".next/server", ".next/static"]
            if not workspace:
                trees += ["src"]
    for name in names:
        path = folder / name
        sources[path.relative_to(root).as_posix()] = digest(path)
    for tree in trees:
        base = folder / tree
        if not base.exists():
            continue
        require(base.resolve() == base, "Unexpected release link")
        for path in base.rglob("*"):
            if path.name.startswith(".env") or path.name in ("__pycache__", "node_modules"):
                continue
            require(not path.is_symlink(), "Unexpected link inside bundle")
            if not path.is_file():
                continue
            name = path.relative_to(root).as_posix()
            if tree.startswith("."):
                # The server supplies its own protected launcher outside the build.
                if path == folder / ".medusa/server/start-cli.cjs":
                    continue
                if path.suffix in {".js", ".mjs", ".cjs", ".css", ".wasm"}:
                    builds[name] = digest(path)
            elif not any(s.startswith(".") for s in path.relative_to(folder).parts):
                sources[name] = digest(path)
    require(builds or legacy_admin, "Missing compiled application")
    return fingerprint(sources), fingerprint(builds) if builds else None


def release(path):
    require(path.parent == ROOT and TAG.fullmatch(path.name) and path.resolve(strict=True) == path,
            "Unexpected production release")
    pins = {}
    for app in APPS:
        marker = path / "apps" / app / MARKER
        if marker.exists() or marker.is_symlink():
            require(marker.resolve() == marker and marker.stat().st_size < 1024, "Invalid revision file")
            info = json.loads(marker.read_bytes())
            tag = TAG.fullmatch(info["release"])
            require(tag and re.fullmatch("[0-9a-f]{40}", info["commit"]) and info["commit"].startswith(tag[1]),
                    "Invalid release commit")
            commit, source, build = info["commit"], info["source"], info["build"]
        else:
            commit, source, build = LEGACY[app]
            info = dict(commit=commit, source=source, build=build)
        # The old admin's .next and extra sources are private. Its startup files and
        # dependency lock remain readable. Biz can also check the entire legacy build.
        measured = measure(path, app, legacy_admin=app == "admin" and not marker.exists())
        require(measured == (source, build), f"Unexpected production file change in {app}")
        pins[app] = info
    require(any(v.get("release") == path.name for v in pins.values()) or path.name == "20261223-9f07159-r34",
            "Cannot match the active version to its components")
    return dict(active=path.name, services=pins)


def inspect(candidate=None):
    before = LINK.resolve(strict=True)
    units = ["d4u-medusa-" + name for name in [
        "backend", "admin", "web@3001", "web@3011", "backend@9057", "backend@9058"]]
    states = subprocess.run(["systemctl", "is-active", *units], capture_output=True, text=True,
                            timeout=8).stdout.splitlines()
    require(len(states) == len(units) and states[1] == "active" and
            sorted(states[2:4]) == ["active", "inactive"],
            "Verify admin and active web slot")
    # Keep the full set in the deployment snapshot, including a temporary overlap.
    ports = [port for port, state in zip((9055, 9057, 9058), (states[0], *states[4:]))
             if state == "active"]
    require(ports, "No active backend service")
    current = release(before)
    current["backend_ports"] = ports
    current["web_slot"] = 3001 if states[2] == "active" else 3011
    if candidate:
        require(TAG.fullmatch(candidate) and candidate != before.name, "Invalid candidate")
        current["candidate"] = release(ROOT / candidate)
    require(before == LINK.resolve(strict=True), "Concurrent version switch")
    return current


if __name__ == "__main__":
    print(json.dumps(inspect(*sys.argv[1:])))
