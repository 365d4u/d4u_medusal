"""Offline tests for GitHub Actions. No credentials or production requests."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent))
import production_guard

guard = vars(production_guard)
HEAD = "a" * 40
BASE = "b" * 40
WORKFLOW_PATH = Path(__file__).resolve().parents[1] / ".github/workflows/deploy-production.yml"


def _workflow_steps(body):
    """Parse named steps under jobs.deploy using stdlib only."""
    deploy_section = body.split("\n  prune-caches:\n", 1)[0]
    parts = re.split(r"(?=^      - (?:name|uses): )", deploy_section, flags=re.M)
    steps = []
    for part in parts[1:]:
        match = re.match(r"^      - name: (.+)$", part, flags=re.M)
        if match:
            steps.append((match.group(1).strip(), part))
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
        self.assertEqual([c.args[0] for c in self.git.call_args_list].count("merge-base"), 4)
        self.change.update({"apps/backend": "apps/backend/src/file", "apps/admin": "apps/admin/src/page"})
        self.assertEqual(self.targets(self.commits, HEAD), "backend,admin")
        self.change["apps/web"] = "packages/contracts/src/x.ts"
        self.assertEqual(self.targets(self.commits, HEAD), "backend,web,admin")

    def test_compatibility_is_preserved_and_migrations_are_reported(self):
        self.change["apps/storefront"] = "apps/storefront/src/x"
        with self.assertRaises(SystemExit):
            self.targets(self.commits, HEAD)
        self.change.clear()
        self.change["apps/backend"] = "apps/backend/src/migrations/change.ts"
        with patch("builtins.print") as log:
            self.assertEqual(self.targets(self.commits, HEAD), "backend")
            self.assertIn("migrations/change.ts", str(log.call_args_list))
        self.assertEqual(self.targets(self.commits, HEAD, verify_only=True), "verify")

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

    def test_worker69_workflow_contract_and_isolation(self):
        body = WORKFLOW_PATH.read_text()
        on_section = body.split("\non:\n", 1)[1].split("\nconcurrency:\n", 1)[0]
        self.assertIn("  workflow_dispatch:\n", on_section)
        for forbidden_trigger in ("  push:", "  pull_request:", "  schedule:"):
            self.assertNotIn(forbidden_trigger, on_section)
        for forbidden_action in ("actions/upload-artifact", "actions/download-artifact"):
            self.assertNotIn(forbidden_action, body)

        steps = _workflow_steps(body)
        step_map = dict(steps)
        names = [name for name, _ in steps]
        expected_order = [
            "Preflight production and compare dependency locks",
            "Preflight worker 69 and compare backend dependency lock",
            "Verify per-service ancestry, production files, targets and remote HEAD",
            "Build backend without the Medusa admin",
            "Package selected runtimes and check archive contents",
            "Stage, assemble, activate and collect old releases",
            "Sync backend release to worker 69",
            "Remove production SSH credentials",
        ]
        self.assertEqual([names.index(n) for n in expected_order], sorted(names.index(n) for n in expected_order))

        preflight69 = step_map["Preflight worker 69 and compare backend dependency lock"]
        self.assertIn("if: env.DEPLOY_BACKEND == 'true' || inputs.targets == 'verify'", preflight69)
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

        package_step = step_map["Package selected runtimes and check archive contents"]
        self.assertIn(".medusa/server/src/worker/index.js", package_step)
        self.assertIn(".medusa/server/public/admin", package_step)

        sync69 = step_map["Sync backend release to worker 69"]
        self.assertIn("if: inputs.targets != 'verify' && env.DEPLOY_BACKEND == 'true'", sync69)
        for secret in (
            "WORKER_69_SSH_HOST",
            "WORKER_69_SSH_PORT",
            "WORKER_69_SSH_USER",
            "WORKER_69_SSH_KEY",
            "WORKER_69_SSH_KNOWN_HOSTS",
        ):
            self.assertIn(f"secrets.{secret}", sync69)
        self.assertNotIn("secrets.PROD_SSH_", sync69)
        self.assertIn("$RUNNER_TEMP/bundles/backend.tar.gz", sync69)
        self.assertIn("trap 'rm -f \"$RUNNER_TEMP/worker69_key\" \"$RUNNER_TEMP/worker69_known_hosts\"' EXIT", sync69)

        for name, block in steps:
            if name not in (
                "Preflight worker 69 and compare backend dependency lock",
                "Sync backend release to worker 69",
            ):
                self.assertNotIn("WORKER_69_SSH_", block, f"Unexpected WORKER_69_SSH_ in step {name}")

        cleanup = step_map["Remove production SSH credentials"]
        self.assertIn("if: always()", cleanup)
        for cred in (
            "$RUNNER_TEMP/deploy_key",
            "$RUNNER_TEMP/known_hosts",
            "$RUNNER_TEMP/worker69_key",
            "$RUNNER_TEMP/worker69_known_hosts",
        ):
            self.assertIn(cred, cleanup)

    def test_worker69_preflight_merges_dual_host_backend_lock_and_cleans_key(self):
        step_map = dict(_workflow_steps(WORKFLOW_PATH.read_text()))
        script = _step_run_script(step_map["Preflight worker 69 and compare backend dependency lock"])

        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            bin_dir = root / "bin"
            bin_dir.mkdir()
            _ensure_sha256sum(bin_dir)
            work = root / "work"
            (work / "apps/backend").mkdir(parents=True)
            lock_bytes = b'{"lockfileVersion":3,"name":"backend"}\n'
            (work / "apps/backend/package-lock.json").write_bytes(lock_bytes)
            local_sha = hashlib.sha256(lock_bytes).hexdigest()
            other_sha = "1" * 64

            _write_exe(
                bin_dir / "ssh",
                "#!/bin/sh\n"
                "set -eu\n"
                + _check_mode_600_shell('"$RUNNER_TEMP/worker69_key"') + "\n"
                + _check_mode_600_shell('"$RUNNER_TEMP/worker69_known_hosts"') + "\n"
                + 'echo "ssh $*" >> "$FAKE_LOG"\n'
                + "printf '%s\\n' \"$FAKE_PREFLIGHT_OUT\"\n",
            )

            def run_preflight(prod_include_nm, prod_lock_sha, preflight_lines):
                runner_temp = root / "runner_temp"
                if runner_temp.exists():
                    shutil.rmtree(runner_temp)
                runner_temp.mkdir()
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
                    "INCLUDE_NM_BACKEND": prod_include_nm,
                    "PROD_LOCK_SHA_BACKEND": prod_lock_sha,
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

            def base_lines(lock_sha, **overrides):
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
                    "LOCK_SHA_BACKEND": lock_sha,
                }
                fields.update(overrides)
                return [f"{k}={v}" for k, v in fields.items()]

            cases = [
                ("false", local_sha, local_sha, "false", "false"),
                ("false", local_sha, other_sha, "true", "true"),
                ("true", other_sha, local_sha, "false", "true"),
                ("true", other_sha, other_sha, "true", "true"),
            ]
            for prod_nm, prod_sha, w69_sha, expected_w69_changed, expected_nm in cases:
                with self.subTest(prod_nm=prod_nm, w69_match=w69_sha == local_sha):
                    proc, gh_env, gh_out, gh_sum, log = run_preflight(prod_nm, prod_sha, base_lines(w69_sha))
                    self.assertEqual(proc.returncode, 0, proc.stderr)
                    self.assertIn(f"INCLUDE_NM_BACKEND={expected_nm}\n", gh_env)
                    self.assertIn("active=20261226-1234567-r10\n", gh_out)
                    self.assertIn(f"LOCK_SHA_BACKEND={w69_sha}\n", gh_out)
                    self.assertIn("sudo /usr/local/sbin/d4u-worker-deploy preflight", log)
                    self.assertIn("- Active release: 20261226-1234567-r10", gh_sum)
                    self.assertIn("- Service state: active", gh_sum)
                    self.assertIn("- MEM_AVAILABLE_MIB: 2048", gh_sum)
                    self.assertIn("- OPT_AVAIL_MB: 10240", gh_sum)
                    self.assertIn("- OPT_USE_PCT: 35%", gh_sum)
                    self.assertIn(f"- backend dependency lock changed (worker 69): {expected_w69_changed}", gh_sum)
                    self.assertIn(f"- backend node_modules included (165 + worker 69): {expected_nm}", gh_sum)
                    for secret_leak in ("150.107.38.69", "d4udeploy", "FAKE-PRIVATE-KEY"):
                        self.assertNotIn(secret_leak, gh_sum)

            for bad in (
                {"ACTIVE_BASENAME": "invalid-release"},
                {"SVC_WORKER": "inactive"},
                {"SHARED_ENV_READY": "false"},
                {"LOCK_SHA_BACKEND": "not-a-sha"},
            ):
                with self.subTest(bad=bad):
                    proc, _, _, _, _ = run_preflight("false", local_sha, base_lines(local_sha, **bad))
                    self.assertNotEqual(proc.returncode, 0)

    def test_worker69_sync_step_order_verification_and_cleanup(self):
        step_map = dict(_workflow_steps(WORKFLOW_PATH.read_text()))
        script = _step_run_script(step_map["Sync backend release to worker 69"])

        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            bin_dir = root / "bin"
            bin_dir.mkdir()
            _write_exe(
                bin_dir / "ssh",
                "#!/bin/sh\n"
                "set -eu\n"
                + _check_mode_600_shell('"$RUNNER_TEMP/worker69_key"') + "\n"
                + _check_mode_600_shell('"$RUNNER_TEMP/worker69_known_hosts"') + "\n"
                + 'echo "ssh $*" >> "$FAKE_LOG"\n'
                + 'case "$*" in\n'
                + '  *"d4u-worker-deploy status"*)\n'
                + "    printf '%s\\n' \"$FAKE_STATUS_OUT\"\n"
                + "    ;;\n"
                + "esac\n",
            )
            _write_exe(
                bin_dir / "scp",
                "#!/bin/sh\n"
                "set -eu\n"
                + _check_mode_600_shell('"$RUNNER_TEMP/worker69_key"') + "\n"
                + _check_mode_600_shell('"$RUNNER_TEMP/worker69_known_hosts"') + "\n"
                + 'echo "scp $*" >> "$FAKE_LOG"\n',
            )

            release_name = "20261227-abcdef1-r99"
            stage_id = "run-12345-1"

            def run_sync(status_lines):
                runner_temp = root / "runner_temp"
                if runner_temp.exists():
                    shutil.rmtree(runner_temp)
                (runner_temp / "bundles").mkdir(parents=True)
                (runner_temp / "bundles/backend.tar.gz").write_bytes(b"archive-bytes")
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
                    "WORKER_69_SSH_HOST": "150.107.38.69",
                    "WORKER_69_SSH_PORT": "2222",
                    "WORKER_69_SSH_USER": "d4udeploy",
                    "WORKER_69_SSH_KEY": "FAKE-PRIVATE-KEY-MATERIAL",
                    "WORKER_69_SSH_KNOWN_HOSTS": "150.107.38.69 ssh-ed25519 AAAA",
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
                self.assertFalse((runner_temp / "worker69_key").exists())
                self.assertFalse((runner_temp / "worker69_known_hosts").exists())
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
            self.assertEqual(len(commands), 7, commands)
            self.assertIn(f"mkdir -m 700 /opt/d4u-medusa-worker/actions-stage/{stage_id}", commands[0])
            self.assertTrue(commands[1].startswith("scp "))
            self.assertIn("/bundles/backend.tar.gz", commands[1])
            self.assertIn(f"d4udeploy@150.107.38.69:/opt/d4u-medusa-worker/actions-stage/{stage_id}/", commands[1])
            self.assertIn(
                f"sudo /usr/local/sbin/d4u-worker-deploy stage --release {release_name} --stage-id {stage_id}",
                commands[2],
            )
            self.assertIn(f"sudo /usr/local/sbin/d4u-worker-deploy activate --release {release_name}", commands[3])
            self.assertIn("sudo /usr/local/sbin/d4u-worker-deploy status", commands[4])
            self.assertIn("sudo /usr/local/sbin/d4u-worker-deploy gc --keep 3", commands[5])
            self.assertIn("sudo /usr/local/sbin/d4u-worker-deploy status", commands[6])
            self.assertIn(f"Verified worker 69 active release: {release_name}", gh_sum)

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


if __name__ == "__main__":
    unittest.main()
