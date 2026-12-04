"""Offline checks: retries never turn failed tests/builds into a successful gate."""

import contextlib
import io
import subprocess
import unittest
from unittest.mock import patch

import gradle_retry


RATE_LIMIT = """FAILURE: Build failed with an exception.
* What went wrong:
Could not resolve all artifacts for configuration 'classpath'.
Could not resolve org.springframework.boot:spring-boot-buildpack-platform:4.1.3.
Could not GET 'https://repo.maven.apache.org/maven2/example.pom'.
Received status code 429 from server: Too Many Requests
* Try:
Run with --stacktrace.
"""


class GradleRetryTest(unittest.TestCase):
    def run_results(self, results):
        command = ['sh', 'gradlew', '--no-daemon', 'test']
        with patch.object(gradle_retry.subprocess, 'run', side_effect=results) as execute, \
                patch.object(gradle_retry.time, 'sleep') as pause, \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            code = gradle_retry.run_gradle(command)
        for call in execute.call_args_list:
            self.assertEqual(call.args[0], command)
            self.assertEqual(call.kwargs['cwd'], gradle_retry.BACKEND)
        return code, execute, pause

    def result(self, code=1, stdout='', stderr=''):
        return subprocess.CompletedProcess(['gradlew'], code, stdout, stderr)

    def test_success_runs_once(self):
        code, execute, pause = self.run_results([self.result(0)])
        self.assertEqual(code, 0)
        self.assertEqual(execute.call_count, 1)
        pause.assert_not_called()

    def test_dependency_429_retries_with_bounded_backoff(self):
        code, execute, pause = self.run_results([
            self.result(stderr=RATE_LIMIT), self.result(stdout=RATE_LIMIT), self.result(0)])
        self.assertEqual(code, 0)
        self.assertEqual(execute.call_count, 3)
        self.assertEqual([call.args[0] for call in pause.call_args_list], [20, 40])

    def test_exhausted_rate_limit_preserves_failure_code(self):
        code, execute, pause = self.run_results([self.result(7, stderr=RATE_LIMIT)] * 3)
        self.assertEqual(code, 7)
        self.assertEqual(execute.call_count, 3)
        self.assertEqual(pause.call_count, 2)

    def test_permanent_resolution_and_compile_failures_are_not_retried(self):
        for output in (RATE_LIMIT.replace('429', '404'),
                       RATE_LIMIT.replace('429', '401'),
                       RATE_LIMIT.replace('* Try:', 'Compilation failed\n* Try:'),
                       'Compilation failed: cannot find symbol'):
            with self.subTest(output=output):
                code, execute, pause = self.run_results([self.result(1, stderr=output)])
                self.assertEqual(code, 1)
                self.assertEqual(execute.call_count, 1)
                pause.assert_not_called()

    def test_test_failure_with_incidental_429_is_not_retried(self):
        output = RATE_LIMIT + '\n* What went wrong:\nThere were failing tests.\n* Try:\n'
        # Use the actual Gradle test-failure summary, with dependency text only in earlier output.
        output = output.replace('* What went wrong:', 'Earlier dependency output:', 1)
        code, execute, pause = self.run_results([self.result(1, stdout=output)])
        self.assertEqual(code, 1)
        self.assertEqual(execute.call_count, 1)
        pause.assert_not_called()

    def test_even_a_mixed_failure_summary_cannot_retry_failed_tests(self):
        output = RATE_LIMIT.replace('* Try:', 'There were failing tests.\n* Try:')
        code, execute, pause = self.run_results([self.result(1, stderr=output)])
        self.assertEqual(code, 1)
        self.assertEqual(execute.call_count, 1)
        pause.assert_not_called()


if __name__ == '__main__':
    unittest.main()
