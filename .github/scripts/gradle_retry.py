"""Retry Gradle dependency-resolution HTTP 429 failures, preserving all other failures."""

import os
from pathlib import Path
import subprocess
import sys
import time


BACKEND = Path(__file__).resolve().parents[2] / 'backend'


def run_gradle(arguments):
    for attempt in range(3):
        result = subprocess.run(arguments, cwd=BACKEND, capture_output=True,
                                encoding='utf-8', errors='replace')
        sys.stdout.write(result.stdout)
        sys.stderr.write(result.stderr)
        summary = (result.stdout + result.stderr).partition('* What went wrong:')[2].partition('* Try:')[0]
        rate_limited = ('Could not resolve' in summary
                        and 'Received status code 429 from server' in summary
                        and 'There were failing tests' not in summary
                        and 'Compilation failed' not in summary)
        if result.returncode == 0 or not rate_limited or attempt == 2:
            return result.returncode
        delay = 20 * (attempt + 1)
        print(f'Gradle dependency download rate-limited; retry {attempt + 2}/3 in {delay}s.', flush=True)
        time.sleep(delay)


if __name__ == '__main__':
    wrapper = ['cmd', '/c', str(BACKEND / 'gradlew.bat')] if os.name == 'nt' else ['sh', str(BACKEND / 'gradlew')]
    sys.exit(run_gradle(wrapper + sys.argv[1:]))
