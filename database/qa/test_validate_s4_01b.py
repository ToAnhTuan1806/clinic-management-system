"""Offline failure/lifecycle checks; no Docker resources or real test failures are created."""

import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import validate_s4_01b as runner
import validate_d12


class RunnerTest(unittest.TestCase):
    def test_junit_rejects_missing_empty_and_malformed_reports(self):
        with tempfile.TemporaryDirectory() as directory:
            backend = Path(directory)
            reports = backend / 'build/test-results/mysqlTest'
            reports.mkdir(parents=True)
            with patch.object(validate_d12, 'BACKEND', backend):
                with self.assertRaises(RuntimeError):
                    runner.junit('mysqlTest')
                report = reports / 'TEST-fixture.xml'
                report.write_text('<testsuite tests="0"/>')
                with self.assertRaises(RuntimeError):
                    runner.junit('mysqlTest')
                report.write_text('<invalid')
                with self.assertRaises(validate_d12.ET.ParseError):
                    runner.junit('mysqlTest')

    def exercise(self, *, failure=None, counts=None, **options):
        calls = []
        secrets = set()
        owner = None

        def command(args, **kwargs):
            nonlocal owner
            calls.append(args)
            code, output = 0, ''
            if args[:3] == ['docker', 'volume', 'create']:
                owner = args[args.index('--label') + 1].split('=', 1)[1]
            elif args[:3] == ['docker', 'volume', 'inspect'] and '--format' in args:
                output = 'foreign-owner' if failure == 'ownership' else owner
            elif args[:3] in (['docker', 'container', 'inspect'], ['docker', 'volume', 'inspect']):
                code = 1  # No existing resource with the generated name.
            elif args[:2] == ['docker', 'create']:
                code, output = (1, '') if failure == 'create' else (0, 'owned-container-id')
            elif args[:2] == ['docker', 'exec'] and kwargs.get('input', '').startswith('SELECT VERSION'):
                output = '8.4.13\t+00:00\tutf8mb4_0900_ai_ci'
            elif args[:2] == ['docker', 'info'] and failure == 'docker':
                code = 1
            elif args[:2] == ['docker', 'stop'] and failure in ('cleanup', 'test-and-cleanup'):
                code = 1
            elif any(str(arg).endswith('gradle_retry.py') for arg in args):
                if failure == 'interrupt':
                    raise KeyboardInterrupt()
                secrets.update((kwargs['env']['DB_PASSWORD'], kwargs['env']['MYSQL_ROOT_PASSWORD']))
                output = '\n'.join(secrets)
                if failure in ('test', 'test-and-cleanup'):
                    code = 7
            return subprocess.CompletedProcess(args, code, output, '')

        with tempfile.TemporaryDirectory() as directory:
            backend = Path(directory)
            hashes = [{'V1': 'original'}, {'V1': 'changed' if failure == 'hashes' else 'original'}]
            with patch.object(runner, 'BACKEND', backend), \
                    patch.object(runner.subprocess, 'check_output', return_value='test-head'), \
                    patch.object(runner.subprocess, 'run', side_effect=command), \
                    patch.object(runner, 'migration_hashes', side_effect=hashes), \
                    patch.object(runner, 'junit', return_value=counts or {'pass': 2, 'fail': 0, 'skipped': 0},
                                 side_effect=RuntimeError('Missing JUnit results') if failure == 'reports' else None), \
                    patch.dict(os.environ, {'GITHUB_STEP_SUMMARY': str(backend / 'summary'), 'CLINIC_QA_OWNER': 'unit-check'}), \
                    contextlib.redirect_stdout(io.StringIO()):
                error = None
                try:
                    runner.main(**options)
                except (RuntimeError, KeyboardInterrupt) as caught:
                    error = str(caught)
            evidence = json.loads(next(backend.glob('build/s4-01b-*/evidence.json')).read_text())
            for log in backend.glob('build/s4-01b-*/*.log'):
                for secret in secrets:
                    self.assertFalse(secret in log.read_text(), 'DB credential found in log')
            summary = (backend / 'summary').read_text()
            for secret in secrets:
                self.assertFalse(secret in summary, 'DB credential found in summary')
            return calls, evidence, error

    def test_local_full_and_stress_commands_remain_compatible(self):
        for stress in (False, True):
            with self.subTest(stress=stress):
                calls, evidence, error = self.exercise(concurrency_only=stress)
                self.assertIsNone(error)
                gradle = [args for args in calls if any(str(arg).endswith('gradle_retry.py') for arg in args)]
                self.assertEqual(len(gradle), 3)
                self.assertEqual(sum('--tests' in args for args in gradle), 3 if stress else 0)
                self.assertEqual(evidence['status'], 'PASS')
                self.assertFalse(any(args[:2] == ['docker', 'rm'] for args in calls))
                self.assertFalse(any(args[:3] == ['docker', 'volume', 'rm'] for args in calls))

    def test_ci_runs_full_mysql_once_then_removes_only_owned_resources(self):
        calls, evidence, error = self.exercise(mysql_only=True, cleanup=True)
        self.assertIsNone(error)
        gradle = [args for args in calls if any(str(arg).endswith('gradle_retry.py') for arg in args)]
        self.assertEqual(len(gradle), 1)
        self.assertIn('mysqlTest', gradle[0])
        self.assertNotIn('--tests', gradle[0])
        self.assertTrue(evidence['container_removed'] and evidence['volume_removed'])
        self.assertIn(['docker', 'rm', 'owned-container-id'], calls)
        self.assertIn(['docker', 'volume', 'rm', evidence['volume']], calls)

    def test_targeted_mysql_preserves_filters_and_requires_mysql_only(self):
        classes = ['com.clinicmanagement.MySqlPaymentTest', 'com.clinicmanagement.MySqlMigrationTest']
        calls, evidence, error = self.exercise(mysql_only=True, cleanup=True, test_classes=classes)
        self.assertIsNone(error)
        gradle = next(args for args in calls if any(str(arg).endswith('gradle_retry.py') for arg in args))
        self.assertEqual(gradle[-4:], ['--tests', classes[0], '--tests', classes[1]])
        self.assertTrue(evidence['container_removed'] and evidence['volume_removed'])
        with patch.object(runner.subprocess, 'run') as command:
            with self.assertRaises(ValueError):
                runner.main(test_classes=classes)
            command.assert_not_called()

    def test_browser_command_requires_isolated_target_and_explicit_argv(self):
        command = ['node', 'synthetic-driver.mjs']
        calls, evidence, error = self.exercise(mysql_only=True, cleanup=True, browser_command=command)
        self.assertIsNone(error)
        gradle = next(args for args in calls if any(str(arg).endswith('gradle_retry.py') for arg in args))
        self.assertEqual(gradle[-2:], ['--tests', 'com.clinicmanagement.MySqlBrowserAcceptanceHarnessTest'])
        self.assertTrue(evidence['container_removed'] and evidence['volume_removed'])
        for options in ({'browser_command': command}, {'mysql_only': True, 'browser_command': 'node driver'},
                        {'mysql_only': True, 'browser_command': [1]},
                        {'mysql_only': True, 'browser_command': []},
                        {'mysql_only': True, 'browser_command': {}},
                        {'mysql_only': True, 'browser_command': command, 'test_classes': ['OtherTest']}):
            with self.subTest(options=options), patch.object(runner.subprocess, 'run') as process:
                with self.assertRaises(ValueError):
                    runner.main(**options)
                process.assert_not_called()

    def test_quality_failures_are_nonzero_and_still_cleanup(self):
        for failure in ('test', 'reports', 'hashes', 'cleanup', 'test-and-cleanup', 'interrupt'):
            with self.subTest(failure=failure):
                _, evidence, error = self.exercise(failure=failure, mysql_only=True, cleanup=True)
                self.assertIsNotNone(error)
                self.assertEqual(evidence['status'], 'FAIL')
                self.assertTrue(evidence['container_removed'] and evidence['volume_removed'])
                if failure == 'test-and-cleanup':
                    self.assertIn('mysqlTest failed', error)  # Cleanup must not replace the test failure.
        for counts in ({'pass': 1, 'fail': 1, 'skipped': 0}, {'pass': 1, 'fail': 0, 'skipped': 1}):
            with self.subTest(counts=counts):
                _, evidence, error = self.exercise(counts=counts, mysql_only=True, cleanup=True)
                self.assertIsNotNone(error)
                self.assertEqual(evidence['status'], 'FAIL')

    def test_setup_failures_never_remove_foreign_resources(self):
        for failure in ('docker', 'ownership', 'create'):
            with self.subTest(failure=failure):
                calls, evidence, error = self.exercise(failure=failure, mysql_only=True, cleanup=True)
                self.assertIsNotNone(error)
                self.assertFalse(any(args[:2] == ['docker', 'rm'] for args in calls))
                self.assertEqual(any(args[:3] == ['docker', 'volume', 'rm'] for args in calls), failure == 'create')


if __name__ == '__main__':
    unittest.main()
