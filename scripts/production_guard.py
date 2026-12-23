"""Check a single Biz-authorized Medusa production run at each release boundary."""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
from urllib import error, request

ENDPOINT = "https://bizcli.custom365d.com/api/v1/managed-projects/d4u_medusa_prod/deploy/actions/verify"
APPS = ("backend", "web", "admin", "storefront")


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


def check_migrations(files, base, commit):
    blobs = {}
    for name in files.split("\0"):
        if "/migrations/" not in name.lower() and not name.lower().endswith(".sql"):
            continue
        require(re.fullmatch(r"apps/backend/src/modules/[\w-]+/migrations/Migration\d{14}\.ts", name)
                and not git("ls-tree", base, "--", name), "Only new Medusa migrations can have receipts")
        # Resolving the exact Git object also rejects missing or deleted paths.
        blobs[name] = git("rev-parse", "--verify", commit + ":" + name)
    if blobs:
        encoded = json.dumps(blobs, sort_keys=True, separators=(",", ":")).encode()
        require(hashlib.sha256(encoded).hexdigest() == os.environ.get("MEDUSA_APPLIED_MIGRATIONS_SHA256"),
                "Verify the production migration receipt separately before deployment")


def required_targets(commits, commit, verify_only=False):
    require(set(commits) == set(APPS), "Incomplete production inventory")
    targets = []
    for app in APPS:
        base = commits[app]
        require(re.fullmatch("[a-f0-9]{40}", base), "Unknown component commit")
        git("merge-base", "--is-ancestor", base, commit)
        paths = ["apps/" + app]
        if app != "storefront":
            paths.append("packages/contracts")
        if app == "backend":
            paths.append("packages/customization-core")
        files = git("diff", "--no-renames", "--name-only", "-z", base, commit, "--", *paths)
        if not files or verify_only:
            continue
        require(app != "storefront", "Compatibility service changes require separate review")
        check_migrations(files, base, commit)
        targets.append(app)
    return ",".join(targets) or "verify"


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def verify(phase):
    env = os.environ
    require(env["GITHUB_REPOSITORY"] == "365d4u/d4u_medusal" and env["GITHUB_REF"] == "refs/heads/main"
            and env["GITHUB_RUN_ATTEMPT"] == "1", "Start a new reviewed run from Medusa main")
    commit, targets = env["GITHUB_SHA"], env["TARGETS"]
    ticket = env["BIZ_PLAN"]
    require(re.fullmatch(r"[1-9]\d{0,9}\.[a-f0-9]{64}", ticket), "Run the Medusa Biz preflight first")
    payload = dict(phase=phase, ticket=ticket, targets=targets, commit=commit,
                   run=env["GITHUB_RUN_ID"], release=env["RELEASE_NAME"])
    req = request.Request(ENDPOINT, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    try:
        with request.build_opener(NoRedirect).open(req, timeout=90) as res:
            result = json.load(res)
    except (error.URLError, TimeoutError, ValueError):
        raise SystemExit("Biz could not confirm the active services or reviewed plan. Inspect production.") from None
    switched = phase == "complete" and targets != "verify"
    expected = env["RELEASE_NAME"] if switched else env["BASE_RELEASE"]
    require(result["active"] == expected, "Active release changed")
    if not switched:
        require(required_targets(result["commits"], commit, targets == "verify") == targets,
                "Targets differ from the live-to-main diff")
    if phase != "complete":
        check_main(commit)
    print(f"Verified {phase} for {targets} on {commit} (active {expected})")


if __name__ == "__main__":
    verify(sys.argv[1])
