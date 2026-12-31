"""Compare the selected GitHub Actions build to production and the live main branch."""
import base64
import io
import json
import os
import re
import subprocess
import sys
from pathlib import Path

if __package__:
    from .production_inventory import MARKER, NEXT, content_digest, fingerprint, measure
else:
    from production_inventory import MARKER, NEXT, content_digest, fingerprint, measure

APPS = ("backend", "web", "admin")


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def git(*args, env=None):
    return subprocess.check_output(["git", "--no-replace-objects", *args], env=env,
                                   stderr=subprocess.PIPE, timeout=60).decode().strip()


def check_main(commit):
    require(re.fullmatch("[a-f0-9]{40}", commit) and git("rev-parse", "HEAD") == commit, "Checkout changed")
    require(not git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"),
            "Checkout contains changes")
    # Keep checkout credentials out of the build and the Git command line.
    auth = base64.b64encode(("x-access-token:" + os.environ["GH_TOKEN"]).encode()).decode()
    env = dict(os.environ, GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="http.https://github.com/.extraheader",
               GIT_CONFIG_VALUE_0="AUTHORIZATION: basic " + auth, GIT_TERMINAL_PROMPT="0")
    remote = git("ls-remote", "--symref", "origin", "HEAD", "refs/heads/main", env=env)
    require(remote.splitlines() == ["ref: refs/heads/main\tHEAD", commit + "\tHEAD", commit + "\trefs/heads/main"],
            "Remote HEAD or main changed. Merge, test and review a new plan.")


def git_sources(app, commit):
    """Rebuild the deployed source inventory from Git blobs, independent of server metadata."""
    prefix = f"apps/{app}/"
    names = ["package.json", "package-lock.json", "public"]
    if app == "backend":
        names += ["src", "assets", "scripts", "medusa-config.ts", "instrumentation.ts", "tsconfig.json"]
    else:
        names += ["next.config.ts", *NEXT[app]]
    stream = subprocess.check_output(["git", "--no-replace-objects", "ls-tree", "-rz", commit, "--",
                                      *(prefix + name for name in names)], timeout=60, cwd=os.environ.get("GITHUB_WORKSPACE"))
    items = []
    for entry in stream.split(b"\0"):
        if not entry:
            continue
        meta, name = entry.decode().split("\t", 1)
        mode, kind, oid = meta.split()
        if any(part.startswith(".") or part in ("node_modules", "__pycache__") for part in name.split("/")):
            continue
        require(kind == "blob" and mode in ("100644", "100755"), "Unexpected Git object")
        items.append((name, oid))
    data = io.BytesIO(subprocess.check_output(["git", "--no-replace-objects", "cat-file", "--batch"],
                                              input="".join(oid + "\n" for _, oid in items).encode(), timeout=60))
    result = {}
    for name, oid in items:
        key, kind, size = data.readline().decode().split()
        value = data.read(int(size))
        require(key == oid and kind == "blob" and data.read(1) == b"\n", "Incomplete Git source")
        result[name] = content_digest(Path(name), value)
    require(result, "Missing Git sources")
    return fingerprint(result)


def required_targets(commits, commit, verify_only=False):
    require(set(commits) == set(APPS), "Incomplete production inventory")
    targets, migrations = [], set()
    for app in APPS:
        base = commits[app]
        require(re.fullmatch("[a-f0-9]{40}", base), "Unknown component commit")
        git("merge-base", "--is-ancestor", base, commit)
        paths = ["apps/" + app, "packages/contracts"]
        if app == "backend":
            paths.extend(["packages/customization-core", "packages/db-migrate"])
        files = git("diff", "--no-renames", "--name-only", "-z", base, commit, "--", *paths)
        if not files:
            continue
        migrations.update(name for name in files.split("\0")
                          if "/migrations/" in name.lower() or name.lower().endswith(".sql"))
        targets.append(app)
    if migrations:
        print("::warning::Review migrations separately. This workflow does not run migrations or backfills.")
        for name in sorted(migrations):
            print("Migration file", repr(name))
    print("Pending services:", ", ".join(targets) or "none")
    return "verify" if verify_only else (",".join(targets) or "verify")


def marker_path(app):
    return Path(os.environ["RUNNER_TEMP"]) / "revisions" / app / MARKER


def mark(app, commit, release):
    require(app in NEXT or app == "backend", "Unknown application")
    source, build = measure(Path(os.environ["GITHUB_WORKSPACE"]).resolve(), app, workspace=True)
    require(source == git_sources(app, commit), "Packaged files differ from the pinned Git commit")
    path = marker_path(app)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(dict(commit=commit, release=release, source=source, build=build)))


def compare(phase, data, baseline, targets, release):
    candidate = data.pop("candidate", None)
    require(data == baseline, "Production changed. Reconcile the new version before uploading or switching.")
    if phase == "activate":
        expected = dict(baseline["services"])
        for app in targets.split(","):
            expected[app] = json.loads(marker_path(app).read_bytes())
        require(candidate == dict(active=release, services=expected), "Assembled services differ from the build")


def verify(phase):
    env = os.environ
    require(env["GITHUB_REPOSITORY"] == "365d4u/d4u_medusal" and env["GITHUB_REF"] == "refs/heads/main",
            "Production must use Medusa main")
    commit, targets = env["GITHUB_SHA"], env["TARGETS"]
    if phase == "package":
        mark(sys.argv[2], commit, env["RELEASE_NAME"])
        return
    check_main(commit)
    snapshot = Path(env["RUNNER_TEMP"]) / "production.json"
    if targets == "worker":
        if phase == "preflight":
            active = env["WORKER_BASE"]
            match = re.fullmatch(r"[0-9]{8}-([a-f0-9]{7,12})-r[0-9]+", active)
            require(match, "Unknown worker release")
            base = git("rev-parse", "--verify", match[1] + "^{commit}")
            git("merge-base", "--is-ancestor", base, commit)
            changes = git("diff", "--name-only", base, commit, "--", "apps/backend", "packages/db-migrate",
                          "packages/customization-core", "packages/contracts")
            require(changes, "No worker source changes")
            for name in changes.splitlines():
                if "/migrations/" in name or name.endswith(".sql"):
                    print("::warning::Review migration separately", repr(name))
            snapshot.write_text(json.dumps({"worker": active}))
        else:
            require(phase in ("upload", "activate"), "Unexpected worker release step")
            active = json.loads(snapshot.read_bytes())["worker"]
            require(sys.stdin.read().strip() == "/opt/d4u-medusa-worker/releases/" + active,
                    "Active worker release changed")
        return
    if phase == "preflight":
        data = json.loads(snapshot.read_bytes())
        require(data["active"] == env["BASE_RELEASE"], "Active release changed")
        services = data["services"]
        for app, info in services.items():
            require(app in NEXT or app == "backend", "Unexpected app")
            require(re.fullmatch("[a-f0-9]{40}", info["commit"]), "Unexpected commit")
            require(git_sources(app, info["commit"]) == info["source"], "Production source and Git differ")
            print("Verified", app, info["commit"])
        commits = {app: info["commit"] for app, info in services.items()}
        require(required_targets(commits, commit, targets == "verify") == targets,
                "Targets differ from the live-to-main diff")
    else:
        require(phase in ("upload", "activate"), "Unexpected release step")
        compare(phase, json.load(sys.stdin), json.loads(snapshot.read_bytes()), targets, env["RELEASE_NAME"])
    print(f"Verified {phase} for {targets} on {commit}")


if __name__ == "__main__":
    verify(sys.argv[1])
