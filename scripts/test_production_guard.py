"""Offline tests for GitHub Actions. No credentials or production requests."""
import hashlib
import json
import io
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent))
import production_guard
import production_inventory

guard = vars(production_guard)
HEAD = "a" * 40
BASE = "b" * 40
WORKFLOW_PATH = Path(__file__).resolve().parents[1] / ".github/workflows/deploy-production.yml"


def _workflow_steps(body):
    """Parse named workflow steps using stdlib only."""
    deploy_section = body
    parts = re.split(r"(?=^      - (?:name|uses): )", deploy_section, flags=re.M)
    steps = []
    for part in parts[1:]:
        match = re.match(r"^      - name: (.+)$", part, flags=re.M)
        if match:
            steps.append((match.group(1).strip(), re.split(r"^  [^ ]", part, flags=re.M)[0]))
    return steps


def _step_run_script(step_block):
    marker = "\n        run: |\n"
    idx = step_block.index(marker)
    return textwrap.dedent(step_block[idx + len(marker):])


def _write_exe(path, content):
    path.write_text(content)
    path.chmod(0o755)


def _ensure_sha256sum(bin_dir):
    if shutil.which("sha256sum"):
        return
    _write_exe(
        bin_dir / "sha256sum",
        "#!/bin/sh\nexec /usr/bin/shasum -a 256 \"$@\"\n",
    )


def _check_mode_600_shell(path_expr):
    return (
        f'mode=$("{sys.executable}" -c '
        '"import os, sys; print(oct(os.stat(sys.argv[1]).st_mode & 0o777)[2:])" '
        f'{path_expr})\n'
        'test "$mode" = "600"'
    )


class Guard(unittest.TestCase):
    def setUp(self):
        self.commits = dict.fromkeys(guard["APPS"], BASE)
        self.change = {}
        self.git = Mock(side_effect=lambda *args: self.change.get(args[7], "") if args[0] == "diff" else "")
        self.targets = guard["required_targets"]
        self.patch = patch.dict(self.targets.__globals__, git=self.git)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def test_reuses_unchanged_services_and_checks_all_ancestors(self):
        self.assertEqual(self.targets(self.commits, HEAD), "verify")
        self.assertEqual([c.args[0] for c in self.git.call_args_list].count("merge-base"), 3)
        self.change.update({"apps/backend": "apps/backend/src/file", "apps/admin": "apps/admin/src/page"})
        self.assertEqual(self.targets(self.commits, HEAD), "backend,admin")
        self.change["apps/web"] = "packages/contracts/src/x.ts"
        self.assertEqual(self.targets(self.commits, HEAD), "backend,web,admin")

    def test_retired_storefront_is_excluded_and_migrations_are_reported(self):
        self.assertEqual(guard["APPS"], ("backend", "web", "admin"))
        self.change["apps/storefront"] = "apps/storefront/src/x"
        self.assertEqual(self.targets(self.commits, HEAD), "verify")
        self.change.clear()
        self.change["apps/backend"] = "apps/backend/src/migrations/change.ts"
        with patch("builtins.print") as log:
            self.assertEqual(self.targets(self.commits, HEAD), "backend")
            self.assertIn("migrations/change.ts", str(log.call_args_list))
        self.assertEqual(self.targets(self.commits, HEAD, verify_only=True), "verify")

    def test_production_inventory_does_not_require_legacy_storefront_unit(self):
        fake_release = Path("/data/d4u_medusal/releases/20261231-abcdef1-r1")
        with patch.object(production_inventory, "LINK") as link, \
                patch.object(production_inventory, "release", return_value={"active": fake_release.name, "services": {}}), \
                patch.object(production_inventory.subprocess, "run") as run_mock:
            link.resolve.return_value = fake_release
            run_mock.return_value = Mock(stdout="active\nactive\nactive\ninactive\ninactive\ninactive\n")
            result = production_inventory.inspect()
            cmd = run_mock.call_args.args[0]
            self.assertEqual(cmd, [
                "systemctl", "is-active",
                "d4u-medusa-backend", "d4u-medusa-admin",
                "d4u-medusa-web@3001", "d4u-medusa-web@3011",
                "d4u-medusa-backend@9057", "d4u-medusa-backend@9058",
            ])
            self.assertNotIn("d4u-medusa-storefront", cmd)
            self.assertEqual(result["web_slot"], 3001)
            run_mock.return_value = Mock(stdout="active\nactive\ninactive\nactive\ninactive\ninactive\n")
            self.assertEqual(production_inventory.inspect()["web_slot"], 3011)
            run_mock.return_value = Mock(stdout="active\ninactive\nactive\ninactive\ninactive\ninactive\n")
            with self.assertRaises(SystemExit):
                production_inventory.inspect()

    def test_changes_during_upload_and_unselected_components_are_rejected(self):
        base = dict(active="old", services=dict(web="old", backend="old"))
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, RUNNER_TEMP=temp):
            marker = guard["marker_path"]("web")
            marker.parent.mkdir(parents=True)
            marker.write_text(json.dumps("new"))
            args = (base, "web", "new")
            with self.assertRaises(SystemExit):
                guard["compare"]("upload", dict(base, active="other"), *args)
            candidate = dict(active="new", services=dict(web="new", backend="old"))
            guard["compare"]("activate", dict(base, candidate=candidate), *args)
            candidate["services"]["backend"] = "other"
            with self.assertRaises(SystemExit):
                guard["compare"]("activate", dict(base, candidate=candidate), *args)

    def test_workflow_is_independent_of_biz_and_never_runs_sql(self):
        body = (Path(__file__).resolve().parents[1]/".github/workflows/deploy-production.yml").read_text()
        for path in WORKFLOW_PATH.parents[2].glob("scripts/production_*.sh"):
            body += path.read_text()
        for value in ("biz_plan", "BIZ_PLAN", "MEDUSA_APPLIED_MIGRATIONS_SHA256", "db:migrate", "bizcli.custom365d.com"):
            self.assertNotIn(value, body)
        for value in ("check_baseline upload", "check_baseline activate", "production_inventory.py", "environment: production"):
            self.assertIn(value, body)

    def test_rejects_moved_main_or_dirty_checkout(self):
        check = guard["check_main"]
        tip = f"ref: refs/heads/main\tHEAD\n{HEAD}\tHEAD\n{HEAD}\trefs/heads/main"
        with patch.dict(os.environ, GH_TOKEN="fixture"):
            self.git.side_effect = [HEAD, "", tip]
            check(HEAD)
            for sequence in [[HEAD, "", tip.replace(HEAD, BASE)], [HEAD, "?? x"], [BASE]]:
                self.git.side_effect = sequence
                with self.assertRaises(SystemExit):
                    check(HEAD)

    def test_worker_only_checks_ancestry_and_rechecks_active_before_each_switch(self):
        active = "20261231-bbbbbbb-r7"
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
            os.environ, RUNNER_TEMP=tmp, GITHUB_SHA=HEAD, TARGETS="worker", WORKER_BASE=active,
            GITHUB_REF="refs/heads/main", GITHUB_REPOSITORY="365d4u/d4u_medusal"
        ), patch.object(production_guard, "check_main") as main:
            self.git.side_effect = [BASE, "", "apps/backend/src/worker/index.ts"]
            production_guard.verify("preflight")
            self.git.assert_any_call("merge-base", "--is-ancestor", BASE, HEAD)
            for phase in ("upload", "activate"):
                with patch("sys.stdin", io.StringIO("/opt/d4u-medusa-worker/releases/" + active)):
                    production_guard.verify(phase)
                with patch("sys.stdin", io.StringIO("/opt/d4u-medusa-worker/releases/other")):
                    with self.assertRaisesRegex(SystemExit, "Active worker release changed"):
                        production_guard.verify(phase)
            self.assertEqual(main.call_count, 5)
            self.git.side_effect = [BASE, "", ""]
            with self.assertRaisesRegex(SystemExit, "No worker source changes"):
                production_guard.verify("preflight")

    def test_worker69_workflow_contract_and_isolation(self):
        body = WORKFLOW_PATH.read_text()
        on_section = body.split("\non:\n", 1)[1].split("\nconcurrency:\n", 1)[0]
        self.assertIn("  workflow_dispatch:\n", on_section)
        for forbidden_trigger in ("  push:", "  pull_request:", "  schedule:"):
            self.assertNotIn(forbidden_trigger, on_section)
        for target in ("backend", "worker", "web", "admin"):
            job = body.split(f"\n  build-{target}:\n")[1].split("\n  build-")[0].split("\n  activate:")[0]
            for value in ("needs: preflight", f"if: needs.preflight.outputs.{target} == 'true'",
                          "actions/cache@v4", f"bash scripts/production_package.sh {target}",
                          "actions/upload-artifact@v4", "retention-days: 1", "compression-level: 0"):
                self.assertIn(value, job)
            self.assertNotIn("_SSH_", job)
            self.assertIn(f"needs.build-{target}.result == (needs.preflight.outputs.{target} == 'true' && 'success' || 'skipped')", body)
        self.assertIn("needs: [preflight, build-backend, build-worker, build-web, build-admin]", body)
        self.assertIn("!cancelled() && needs.preflight.result == 'success'", body)
        self.assertIn("actions/download-artifact@v4", body)
        self.assertIn("Invalid $target archive digest", body)
        self.assertIn("count >= 31", body)
        self.assertIn("npm run check:shared", body)
        self.assertIn('test("(^|/)invoices(/|$)") | not', body)
        self.assertIn("scripts/test_backend_bluegreen_deploy.py", body)

        steps = _workflow_steps(body)
        step_map = dict(steps)
        names = [name for name, _ in steps]
        expected_order = [
            "Preflight production and compare dependency locks",
            "Preflight worker 69 and check bundle support",
            "Verify per-service ancestry, production files, targets and remote HEAD",
            "Build backend without the Medusa admin",
            "Package backend and check archive contents",
            "Open prod165 SSH master",
            "Open worker69 SSH master",
            "Stage, assemble, activate and collect old releases",
            "Remove production SSH credentials",
        ]
        self.assertEqual([names.index(n) for n in expected_order], sorted(names.index(n) for n in expected_order))

        preflight69 = step_map["Preflight worker 69 and check bundle support"]
        self.assertIn("if: env.BUILD_WORKER == 'true' || inputs.targets == 'verify'", preflight69)
        for secret in (
            "WORKER_69_SSH_HOST",
            "WORKER_69_SSH_PORT",
            "WORKER_69_SSH_USER",
            "WORKER_69_SSH_KEY",
            "WORKER_69_SSH_KNOWN_HOSTS",
        ):
            self.assertIn(f"secrets.{secret}", preflight69)
        self.assertNotIn("secrets.PROD_SSH_", preflight69)
        self.assertIn("trap 'rm -f \"$RUNNER_TEMP/worker69_key\"", preflight69)

        package_step = Path(__file__).with_name("production_package.sh").read_text()
        self.assertNotIn(".medusa/server/src/worker/index.js", package_step)
        self.assertIn("dist/worker", package_step)
        worker_job = body.split("  build-worker:")[1].split("  build-web:")[0]
        self.assertIn("npm run worker:build", worker_job)
        self.assertNotIn("medusa build", worker_job)
        self.assertIn(".medusa/server/public/admin", package_step)

        sync69 = step_map["Open worker69 SSH master"]
        self.assertIn("if: inputs.targets != 'verify' && env.DEPLOY_WORKER == 'true'", sync69)
        for secret in (
            "WORKER_69_SSH_HOST",
            "WORKER_69_SSH_PORT",
            "WORKER_69_SSH_USER",
            "WORKER_69_SSH_KEY",
            "WORKER_69_SSH_KNOWN_HOSTS",
        ):
            self.assertIn(f"secrets.{secret}", sync69)
        self.assertNotIn("secrets.PROD_SSH_", sync69)
        self.assertIn("bash scripts/production_ssh.sh worker69", sync69)
        for name, block in steps:
            if name not in ("Preflight worker 69 and check bundle support", "Open worker69 SSH master"):
                self.assertNotIn("WORKER_69_SSH_", block, f"Unexpected WORKER_69_SSH_ in step {name}")
        cleanup = step_map["Remove production SSH credentials"]
        for value in ("if: always()", "prod165 worker69", "-O exit", '"$socket"', "$host.key", "$host.known_hosts"):
            self.assertIn(value, cleanup)

    def test_restore_only_selected_archives_and_reject_corruption(self):
        steps = dict(_workflow_steps(WORKFLOW_PATH.read_text()))
        script = _step_run_script(steps["Verify selected archives and restore guard inputs"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _ensure_sha256sum(root)
            (root / "bundles").mkdir()
            marker = root / ".d4u-revision.json"
            marker.write_text('{"commit":"fixture"}')
            archive = root / "bundles/web.tar.gz"
            with tarfile.open(archive, "w:gz") as bundle:
                bundle.add(marker, arcname=marker.name)
            release = "20261231-abcdef1-r42"
            env = dict(PATH=f"{tmp}:{os.environ['PATH']}", RUNNER_TEMP=tmp, TARGETS="web",
                       DOWNLOAD_START="0", GITHUB_SHA="abcdef1" + "0" * 33, GITHUB_RUN_NUMBER="42",
                       GITHUB_ENV=str(root / "env"), DRAIN_SECONDS="008", RELEASE_NAME=release,
                       SHA_WEB=hashlib.sha256(archive.read_bytes()).hexdigest())
            snapshot = root / "production.json"
            snapshot.write_text('{"active":"fixture"}')
            prepare = _step_run_script(steps["Prepare deployment artifacts"])
            subprocess.run(["bash", "-c", prepare], env=env, check=True)
            (root / "release-name").rename(root / "bundles/release-name")
            baseline = root / "baseline"
            baseline.mkdir()
            for path in root.glob("production.json*"):
                path.rename(baseline / path.name)

            inventory = baseline / "production.json"
            original = inventory.read_bytes()
            inventory.write_bytes(b"corrupted")
            proc = subprocess.run(["bash", "-c", script], env=env, capture_output=True)
            self.assertNotEqual(proc.returncode, 0)
            self.assertFalse(snapshot.exists())
            inventory.write_bytes(original)
            proc = subprocess.run(["bash", "-c", script], env=env, text=True, capture_output=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual((root / "production.json").read_text(), '{"active":"fixture"}')
            self.assertEqual((root / "revisions/web" / marker.name).read_bytes(), marker.read_bytes())
            self.assertEqual((root / "env").read_text(), f"RELEASE_NAME={release}\nDRAIN_SECONDS=8\n")
            for changes in ({"SHA_WEB": "1" * 64}, {"TARGETS": "web,admin", "SHA_ADMIN": "2" * 64}):
                inventory.write_bytes(original)
                proc = subprocess.run(["bash", "-c", script], env=dict(env, **changes), capture_output=True)
                self.assertNotEqual(proc.returncode, 0)

    def test_cleanup_scoped_to_run_even_after_failure(self):
        prune = WORKFLOW_PATH.read_text().split("\n  prune-caches:")[1]
        self.assertIn("if: always() && github.ref == 'refs/heads/main' && inputs.targets != 'verify'\n", prune)
        script = _step_run_script(dict(_workflow_steps(prune))["Delete temporary production artifacts for this run"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_exe(root / "gh", """#!/bin/sh
echo "$*" >> "$LOG"
case "$*" in
  *--paginate*) echo '{"artifacts":[{"name":"production-2-web","id":12},{"name":"other","id":13},{"name":"preflight-baseline-2","id":14},{"name":"production-2-release","id":15}]}' ;;
esac
""")
            env = dict(os.environ, PATH=f"{tmp}:{os.environ['PATH']}", LOG=str(root/"log"),
                       GITHUB_REPOSITORY="org/repo", GITHUB_RUN_ID="55")
            subprocess.run(["bash", "-c", script], env=env, check=True)
            self.assertEqual((root/"log").read_text().splitlines(), [
                "api --paginate /repos/org/repo/actions/runs/55/artifacts?per_page=100",
                "api --silent --method DELETE /repos/org/repo/actions/artifacts/12",
                "api --silent --method DELETE /repos/org/repo/actions/artifacts/14",
                "api --silent --method DELETE /repos/org/repo/actions/artifacts/15"])

    def test_master_removes_private_files_even_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_exe(root / "ssh", "#!/bin/sh\nset -eu\n"
                       + _check_mode_600_shell('"$RUNNER_TEMP/worker69.key"') + "\n"
                       + _check_mode_600_shell('"$RUNNER_TEMP/worker69.known_hosts"') + "\n"
                       + 'echo "$*" > "$RUNNER_TEMP/command"\nexit "$RESULT"\n')
            for code in (0, 42):
                env = dict(PATH=f"{tmp}:{os.environ['PATH']}", RUNNER_TEMP=tmp, SSH_HOST="host", SSH_USER="deploy",
                           SSH_PORT="2222", SSH_KEY="fixture", SSH_KNOWN_HOSTS="fixture", RESULT=str(code))
                proc = subprocess.run(["bash", Path(__file__).with_name("production_ssh.sh"), "worker69"],
                                      env=env, capture_output=True, text=True)
                self.assertEqual(proc.returncode, code, proc.stderr)
                for value in ("ControlMaster=yes", "StrictHostKeyChecking=yes", "worker69.sock", "deploy@host"):
                    self.assertIn(value, (root / "command").read_text())
                self.assertEqual(set(root.iterdir()), {root / "ssh", root / "command"})

    def test_worker69_preflight_requires_bundle_support_and_cleans_key(self):
        step_map = dict(_workflow_steps(WORKFLOW_PATH.read_text()))
        script = _step_run_script(step_map["Preflight worker 69 and check bundle support"])

        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            bin_dir = root / "bin"
            bin_dir.mkdir()
            _ensure_sha256sum(bin_dir)
            work = root / "work"
            work.mkdir()
            _write_exe(
                bin_dir / "ssh",
                "#!/bin/sh\n"
                "set -eu\n"
                + _check_mode_600_shell('"$RUNNER_TEMP/worker69_key"') + "\n"
                + _check_mode_600_shell('"$RUNNER_TEMP/worker69_known_hosts"') + "\n"
                + 'echo "ssh $*" >> "$FAKE_LOG"\n'
                + "printf '%s\\n' \"$FAKE_PREFLIGHT_OUT\"\n",
            )

            def run_preflight(preflight_lines, target="worker", prod_inventory=None):
                runner_temp = root / "runner_temp"
                if runner_temp.exists():
                    shutil.rmtree(runner_temp)
                runner_temp.mkdir()
                if prod_inventory is not None:
                    (runner_temp / "production.json").write_text(json.dumps(prod_inventory))
                gh_env = root / "gh_env"
                gh_out = root / "gh_out"
                gh_sum = root / "gh_sum"
                log = root / "ssh.log"
                for p in (gh_env, gh_out, gh_sum, log):
                    p.write_text("")
                env = {
                    "PATH": f"{bin_dir}:{os.environ['PATH']}",
                    "RUNNER_TEMP": str(runner_temp),
                    "GITHUB_ENV": str(gh_env),
                    "GITHUB_OUTPUT": str(gh_out),
                    "GITHUB_STEP_SUMMARY": str(gh_sum),
                    "TARGETS": target,
                    "WORKER_69_SSH_HOST": "150.107.38.69",
                    "WORKER_69_SSH_PORT": "2222",
                    "WORKER_69_SSH_USER": "d4udeploy",
                    "WORKER_69_SSH_KEY": "FAKE-PRIVATE-KEY-MATERIAL",
                    "WORKER_69_SSH_KNOWN_HOSTS": "150.107.38.69 ssh-ed25519 AAAA",
                    "FAKE_LOG": str(log),
                    "FAKE_PREFLIGHT_OUT": "\n".join(preflight_lines),
                }
                proc = subprocess.run(
                    ["bash", "-c", script],
                    cwd=work,
                    env=env,
                    text=True,
                    capture_output=True,
                    timeout=10,
                )
                self.assertFalse((runner_temp / "worker69_key").exists())
                self.assertFalse((runner_temp / "worker69_known_hosts").exists())
                return proc, gh_env.read_text(), gh_out.read_text(), gh_sum.read_text(), log.read_text()

            def base_lines(**overrides):
                fields = {
                    "ACTIVE_RELEASE": "/opt/d4u-medusa-worker/releases/20261226-1234567-r10",
                    "ACTIVE_BASENAME": "20261226-1234567-r10",
                    "SVC_WORKER": "active",
                    "WORKER_PID": "4321",
                    "WORKER_NRESTARTS": "0",
                    "SHARED_ENV_READY": "true",
                    "MEM_AVAILABLE_MIB": "2048",
                    "OPT_AVAIL_KB": "10485760",
                    "OPT_AVAIL_MB": "10240",
                    "OPT_USE_PCT": "35%",
                    "WORKER_BUNDLE": "v1",
                }
                fields.update(overrides)
                return [f"{k}={v}" for k, v in fields.items()]

            for target in ("worker", "backend", "verify"):
                proc, gh_env, gh_out, gh_sum, log = run_preflight(base_lines(), target)
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertEqual(gh_env, "WORKER_BASE=20261226-1234567-r10\n")
                self.assertEqual(gh_out, "")
                self.assertIn("sudo /usr/local/sbin/d4u-worker-deploy preflight", log)
                for value in ("Active release: 20261226-1234567-r10", "Service state: active",
                              "MEM_AVAILABLE_MIB: 2048", "OPT_AVAIL_MB: 10240", "OPT_USE_PCT: 35%"):
                    self.assertIn(value, gh_sum)
                for secret_leak in ("150.107.38.69", "d4udeploy", "FAKE-PRIVATE-KEY"):
                    self.assertNotIn(secret_leak, gh_sum)
            self.assertEqual(run_preflight(base_lines(WORKER_BUNDLE=""), "verify")[0].returncode, 0)

            # Verify mode warns (without failing) when worker 69 drifts from prod 165 active backend commit.
            matching_inv = {"services": {"backend": {"commit": "1234567" + "0" * 33}}}
            proc, _, _, gh_sum, _ = run_preflight(base_lines(), "verify", prod_inventory=matching_inv)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertNotIn("::warning::", proc.stdout)
            self.assertNotIn("drifts from prod 165", gh_sum)

            drifting_inv = {"services": {"backend": {"commit": "abcdef0" + "9" * 33}}}
            proc, _, _, gh_sum, _ = run_preflight(base_lines(), "verify", prod_inventory=drifting_inv)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("::warning::Worker 69 active release 20261226-1234567-r10 (1234567) drifts from prod 165 active backend commit abcdef0", proc.stdout)
            self.assertIn("drifts from prod 165 active backend commit", gh_sum)

            for bad in (
                {"ACTIVE_BASENAME": "invalid-release"},
                {"SVC_WORKER": "inactive"},
                {"SHARED_ENV_READY": "false"},
                {"WORKER_BUNDLE": ""},
            ):
                with self.subTest(bad=bad):
                    proc, _, _, _, _ = run_preflight(base_lines(**bad))
                    self.assertNotEqual(proc.returncode, 0)

    def test_worker69_sync_step_order_verification_and_cleanup(self):
        script = Path(__file__).with_name("production_activate.sh").read_text()
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            bin_dir = root / "bin"
            bin_dir.mkdir()
            (root / "scripts").mkdir()
            (root / "scripts/production_inventory.py").touch()
            _write_exe(bin_dir / "python3", "#!/bin/sh\ncat >/dev/null\n")
            _write_exe(bin_dir / "ssh", """#!/bin/sh
set -eu
echo "ssh $*" >> "$FAKE_LOG"
case "$*" in
  *"d4u-actions-deploy status"*) echo "ACTIVE=/data/d4u_medusal/releases/$RELEASE_NAME" ;;
  *"d4u-worker-deploy status"*) echo "$FAKE_STATUS_OUT" ;;
  *"d4u-worker-deploy stage"*) if test "$FAIL" = stage; then exit 1; fi ;;
  *"9055/health"*) if test "$FAIL" = health; then exit 1; fi ;;
esac
""")
            # Both uploads must begin before either returns.
            _write_exe(bin_dir / "scp", """#!/bin/sh
set -eu
echo "scp $*" >> "$FAKE_LOG"
if test "$DEPLOY_BACKEND" = false; then exit 0; fi
case "$*" in
  *worker69:*) touch "$RUNNER_TEMP/worker"; other=prod ;;
  *prod165:*) touch "$RUNNER_TEMP/prod"; other=worker ;;
  *) exit 1 ;;
esac
while ! test -f "$RUNNER_TEMP/$other"; do sleep 0.02; done
""")

            release_name = "20261227-abcdef1-r99"
            stage_id = "run-12345-1"

            def run_sync(status_lines, fail="", target="backend"):
                runner_temp = root / "runner_temp"
                if runner_temp.exists():
                    shutil.rmtree(runner_temp)
                (runner_temp / "bundles").mkdir(parents=True)
                (runner_temp / f"bundles/{target}.tar.gz").write_bytes(b"archive-bytes")
                if target == "backend":
                    (runner_temp / "bundles/worker.tar.gz").write_bytes(b"worker-only")
                gh_sum = root / "gh_sum"
                log = root / "sync.log"
                gh_sum.write_text("")
                log.write_text("")
                env = {
                    "PATH": f"{bin_dir}:{os.environ['PATH']}",
                    "RUNNER_TEMP": str(runner_temp),
                    "GITHUB_STEP_SUMMARY": str(gh_sum),
                    "RELEASE_NAME": release_name,
                    "STAGE_ID": stage_id,
                    "KEEP_RELEASES": "3",
                    "TARGETS": target, "DEPLOY_BACKEND": str(target == "backend").lower(),
                    "GITHUB_SHA": HEAD, "DRAIN_SECONDS": "15", "FAIL": fail,
                    "FAKE_LOG": str(log),
                    "FAKE_STATUS_OUT": "\n".join(status_lines),
                }
                proc = subprocess.run(
                    ["bash", "-c", script],
                    cwd=root,
                    env=env,
                    text=True,
                    capture_output=True,
                    timeout=10,
                )
                return proc, gh_sum.read_text(), log.read_text().splitlines()

            good_status = [
                f"ACTIVE=/opt/d4u-medusa-worker/releases/{release_name}",
                f"ACTIVE_BASENAME={release_name}",
                "SVC_WORKER=active",
                "WORKER_PID=9001",
                f"WORKER_CWD=/opt/d4u-medusa-worker/releases/{release_name}/apps/backend",
                "WORKER_NRESTARTS=0",
                "MEM_AVAIL_MIB=2048",
                "OPT_DISK=35%",
                f"RELEASES={release_name}",
            ]
            proc, gh_sum, commands = run_sync(good_status)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            health = next(i for i, cmd in enumerate(commands) if "9055/health" in cmd)
            switch = next(i for i, cmd in enumerate(commands) if "d4u-worker-deploy activate" in cmd)
            worker_gc = next(i for i, cmd in enumerate(commands) if "d4u-worker-deploy gc" in cmd)
            prod_switch = next(i for i, cmd in enumerate(commands) if "d4u-actions-deploy activate" in cmd)
            prod_gc = next(i for i, cmd in enumerate(commands) if "d4u-actions-deploy gc" in cmd)
            self.assertLess(prod_switch, health)
            self.assertLess(health, switch)
            self.assertLess(switch, worker_gc)
            self.assertLess(worker_gc, prod_gc)
            for label in ("165 upload", "165 assemble", "165 activate and drain", "69 stage wait", "69 activate, health and gc"):
                self.assertRegex(proc.stdout, rf"\[timing\] {label}: [0-9]+s")
            self.assertTrue(all("ControlPath=" in cmd and "ProxyCommand=false" in cmd for cmd in commands))
            commands = [cmd for cmd in commands if "worker69.sock" in cmd]
            self.assertEqual(len(commands), 7, commands)
            self.assertIn(f"mkdir -m 700 /opt/d4u-medusa-worker/actions-stage/{stage_id}", commands[0])
            self.assertTrue(commands[1].startswith("scp "))
            self.assertIn("/bundles/worker.tar.gz", commands[1])
            self.assertIn(f"worker69:/opt/d4u-medusa-worker/actions-stage/{stage_id}/", commands[1])
            self.assertIn(
                f"sudo /usr/local/sbin/d4u-worker-deploy stage --release {release_name} --stage-id {stage_id}",
                commands[2],
            )
            self.assertIn(f"sudo /usr/local/sbin/d4u-worker-deploy activate --release {release_name}", commands[3])
            self.assertIn("sudo /usr/local/sbin/d4u-worker-deploy status", commands[4])
            self.assertIn("sudo /usr/local/sbin/d4u-worker-deploy gc --keep 3", commands[5])
            self.assertIn("sudo /usr/local/sbin/d4u-worker-deploy status", commands[6])
            self.assertIn(f"Verified worker 69 active release: {release_name}", gh_sum)

            proc, _, log = run_sync(good_status, target="worker")
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertFalse(any("prod165" in cmd for cmd in log))
            self.assertTrue(any("/bundles/worker.tar.gz" in cmd for cmd in log))

            proc, _, log = run_sync([], target="web")
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertFalse(any("worker69" in cmd for cmd in log))
            self.assertTrue(any("/bundles/web.tar.gz" in cmd for cmd in log))

            for failure in ("stage", "health"):
                proc, _, log = run_sync(good_status, failure)
                self.assertNotEqual(proc.returncode, 0)
                self.assertFalse(any("d4u-worker-deploy activate" in cmd for cmd in log))
                if failure == "stage":
                    self.assertFalse(any("d4u-actions-deploy activate" in cmd for cmd in log))

            for bad_field in (
                "ACTIVE=/opt/d4u-medusa-worker/releases/20261226-0000000-r1",
                "SVC_WORKER=activating",
                "WORKER_NRESTARTS=1",
            ):
                key = bad_field.split("=", 1)[0]
                bad_status = [bad_field if line.startswith(f"{key}=") else line for line in good_status]
                with self.subTest(bad_field=bad_field):
                    proc, gh_sum, commands = run_sync(bad_status)
                    self.assertNotEqual(proc.returncode, 0)
                    self.assertNotIn("Verified worker 69 active release", gh_sum)
                    self.assertFalse(any("d4u-worker-deploy gc" in cmd for cmd in commands))
                    self.assertFalse(any("d4u-actions-deploy gc" in cmd for cmd in commands))


if __name__ == "__main__":
    unittest.main()
