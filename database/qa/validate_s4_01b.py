"""S4-01B-FIX-01: isolated MySQL 8.4, V14 fresh/upgrade and backend regression.

Uses the existing QA database naming, Flyway guards and JUnit report reader.
Keeps the owned container and volume for inspection; never removes existing resources.
"""

import json
import os
import secrets
import socket
import subprocess
import sys
import time
import uuid

from validate_d12 import BACKEND, ROOT, junit, migration_hashes


def browser_argv(value):
    if not isinstance(value, (list, tuple)) or not value or not all(isinstance(arg, str) and arg.strip() for arg in value):
        raise ValueError('Browser command must be a nonempty JSON argv array')
    return value


def main(task_id='S4-01B-FIX-01', concurrency_only=False, mysql_only=False, cleanup=False, test_classes=(), browser_command=None):
    if test_classes and not mysql_only:
        raise ValueError('Targeted MySQL classes require --mysql-only')
    if browser_command is not None:
        browser_command = browser_argv(browser_command)
        if not mysql_only or test_classes and tuple(test_classes) != ('com.clinicmanagement.MySqlBrowserAcceptanceHarnessTest',):
            raise ValueError('Browser driver requires --mysql-only and only the harness class')
        test_classes = ('com.clinicmanagement.MySqlBrowserAcceptanceHarnessTest',)
    suffix = uuid.uuid4().hex[:12]
    name = 'clinic-s4-01b-' + suffix
    volume = name + '-data'
    owner = os.environ.get('CLINIC_QA_OWNER', suffix)
    variables = ['DB_URL', 'D10_FRESH_URL', 'D10_UPGRADE_URL', 'D11_FRESH_URL',
                 'D11_UPGRADE_URL', 'D11_API_UPGRADE_URL', 'D12_FRESH_URL', 'D12_UPGRADE_URL',
                 'D13_FRESH_URL', 'D13_UPGRADE_URL', 'D13_DASHBOARD_URL',
                 'D14_FRESH_URL', 'D14_UPGRADE_URL', 'S4_V14_FRESH_URL', 'S4_V14_UPGRADE_URL']
    schemas = {key: f'clinic_d02_be_it_s4_{i}_{suffix}' for i, key in enumerate(variables)}
    assert len(set(schemas.values())) == len(variables)
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    assert port not in (3306, 3307)

    env = {key: value for key, value in os.environ.items()
           if not key.startswith(('DB_', 'D10_', 'D11_', 'D12_', 'D13_', 'D14_', 'S4_',
                                  'S407_', 'SPRING_', 'JWT_', 'MYSQL_', 'COMPOSE_', 'CLINIC_', 'CLINICOS_', 'PAYOS_', 'CORS_'))}
    env.update(MYSQL_ROOT_PASSWORD=secrets.token_urlsafe(32), MYSQL_PASSWORD=secrets.token_urlsafe(32),
               MYSQL_USER='clinic_app', MYSQL_TEST_MIGRATIONS_LOCATION='classpath:db/migration')
    env.update(DB_USERNAME=env['MYSQL_USER'], DB_PASSWORD=env['MYSQL_PASSWORD'], S407_PYTHON=sys.executable)
    if browser_command:
        env['S407_BROWSER_COMMAND_JSON'] = json.dumps(browser_command)
    env.update({key: f'jdbc:mysql://127.0.0.1:{port}/{schema}?connectionTimeZone=UTC'
                for key, schema in schemas.items()})
    output = BACKEND / 'build' / ('s4-01b-' + suffix)
    output.mkdir(parents=True)
    hashes = migration_hashes()
    evidence = {'task': task_id, 'head': subprocess.check_output(
        ['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
        'container': name, 'volume': volume, 'port': port, 'schemas': schemas,
        'created': False, 'migration_hashes': hashes}

    def run(args, **options):
        return subprocess.run(args, cwd=BACKEND, env=env, capture_output=True,
                              encoding='utf-8', errors='replace', timeout=600, **options)

    def require(result, message):
        if result.returncode:
            raise RuntimeError(message)
        return result.stdout.strip()

    started = False
    container_id = None
    volume_created = False
    try:
        require(run(['docker', 'info']), 'BLOCKED: Docker Engine unavailable. Start Docker Desktop with Linux containers, then rerun.')
        require(run(['docker', 'image', 'inspect', 'mysql:8.4']), 'Missing mysql:8.4. Run docker pull mysql:8.4, then rerun.')
        for kind, resource in [('container', name), ('volume', volume)]:
            if run(['docker', kind, 'inspect', resource]).returncode == 0:
                raise RuntimeError('Refusing an existing QA resource: ' + resource)
        require(run(['docker', 'volume', 'create', '--label', f'clinic.qa.owner={owner}', volume]),
                'Cannot create owned QA volume')
        volume_created = require(run(['docker', 'volume', 'inspect', '--format',
                                      '{{ index .Labels "clinic.qa.owner" }}', volume]),
                                 'Cannot verify QA volume ownership') == owner
        if not volume_created:
            raise RuntimeError('Refusing a QA volume not owned by this run')
        container_id = require(run(['docker', 'create', '--pull=never', '--name', name,
                     '--label', f'clinic.qa.task={task_id}', '--label', f'clinic.qa.owner={owner}',
                     '-p', f'127.0.0.1:{port}:3306',
                     '-v', volume + ':/var/lib/mysql', '-e', 'MYSQL_ROOT_PASSWORD',
                     '-e', 'MYSQL_PASSWORD', '-e', 'MYSQL_USER', '-e', f'MYSQL_DATABASE={schemas["DB_URL"]}',
                     'mysql:8.4', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_0900_ai_ci',
                     '--default-time-zone=+00:00']), 'Cannot create owned MySQL container')
        require(run(['docker', 'start', container_id]), 'Cannot start owned MySQL container')
        started = evidence['created'] = True
        root_sql = ['docker', 'exec', '-i', name, 'sh', '-c',
                    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --protocol=TCP -h 127.0.0.1 -uroot -NB']
        for _ in range(60):
            ready = run(root_sql, input='SELECT VERSION(), @@global.time_zone, @@collation_server;')
            if ready.returncode == 0:
                version, timezone, collation = ready.stdout.strip().split('\t')
                if not (version.startswith('8.4.') and timezone == '+00:00' and collation == 'utf8mb4_0900_ai_ci'):
                    raise RuntimeError('Expected MySQL 8.4.x, UTC and utf8mb4_0900_ai_ci')
                evidence['mysql_version'] = version
                break
            time.sleep(2)
        else:
            raise RuntimeError('MySQL readiness timed out')
        sql = '\n'.join(f"CREATE DATABASE {schema} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci; "
                        f"GRANT ALL ON {schema}.* TO 'clinic_app'@'%';"
                        for key, schema in schemas.items() if key != 'DB_URL')
        require(run(root_sql, input=sql), 'Cannot provision isolated QA schemas')

        gradle = [sys.executable, '-B', str(ROOT / '.github/scripts/gradle_retry.py')]
        tasks = ('mysqlTest',) * 3 if concurrency_only else ('mysqlTest',) if mysql_only else ('test', 'mysqlTest')
        for iteration, task in enumerate(tasks, 1):
            print(f'Running Gradle {task} (--rerun-tasks)', flush=True)
            selection = ['--tests', 'com.clinicmanagement.MySqlAppointmentConcurrencyTest'] if concurrency_only else []
            for test_class in test_classes:
                selection += ['--tests', test_class]
            result = run(gradle + ['--no-daemon', '--rerun-tasks', task] + selection)
            log = result.stdout + result.stderr
            for secret in (env['MYSQL_PASSWORD'], env['MYSQL_ROOT_PASSWORD']):
                log = log.replace(secret, '[REDACTED]')
            key = f'{task}-{iteration}' if concurrency_only else task
            (output / (key + '.log')).write_text(log, encoding='utf-8')
            require(result, f'{task} failed; see {output / (key + ".log")}')
            evidence[key] = junit(task)
            print(f'{key}: {evidence[key]}', flush=True)
            if evidence[key]['fail'] or evidence[key]['skipped']:
                raise RuntimeError(f'{task} has failed or skipped tests')
        if concurrency_only or mysql_only:
            evidence['status'] = 'PASS'
            return
        print('Running Gradle build (tests already rerun above)', flush=True)
        result = run(gradle + ['--no-daemon', '--rerun-tasks', 'build', '-x', 'test'])
        log = result.stdout + result.stderr
        for secret in (env['MYSQL_PASSWORD'], env['MYSQL_ROOT_PASSWORD']):
            log = log.replace(secret, '[REDACTED]')
        (output / 'build.log').write_text(log, encoding='utf-8')
        require(result, f'Backend build failed; see {output / "build.log"}')
        evidence['build'] = 'PASS'
        evidence['status'] = 'PASS'
    except BaseException as error:
        evidence.update(status='BLOCKED' if not started else 'FAIL', reason=str(error))
        raise
    finally:
        had_error = sys.exc_info()[0] is not None
        cleanup_errors = []
        try:
            if container_id:
                evidence['stopped'] = run(['docker', 'stop', '--timeout', '30', container_id]).returncode == 0
                if not evidence['stopped']:
                    cleanup_errors.append('stop container')
                if cleanup:
                    evidence['container_removed'] = run(['docker', 'rm', container_id]).returncode == 0
                    if not evidence['container_removed']:
                        cleanup_errors.append('remove container')
            if cleanup and volume_created:
                evidence['volume_removed'] = run(['docker', 'volume', 'rm', volume]).returncode == 0
                if not evidence['volume_removed']:
                    cleanup_errors.append('remove volume')
        except Exception:
            cleanup_errors.append('Docker cleanup unavailable')
        evidence['migrations_unchanged'] = migration_hashes() == hashes
        if not evidence['migrations_unchanged'] or cleanup_errors:
            evidence['status'] = 'FAIL'
        if cleanup_errors:
            evidence['cleanup_errors'] = cleanup_errors
        (output / 'evidence.json').write_text(json.dumps(evidence, indent=2), encoding='utf-8')
        summary = os.environ.get('GITHUB_STEP_SUMMARY')
        if summary:
            with open(summary, 'a', encoding='utf-8') as report:
                report.write(f'### {task_id}: {evidence["status"]}\n\n')
                for key, counts in evidence.items():
                    if key in ('test', 'mysqlTest') or key.startswith('mysqlTest-'):
                        report.write(f'- {key}: {counts["pass"]} passed, {counts["fail"]} failed, {counts["skipped"]} skipped\n')
                report.write(f'- Migration hashes unchanged: {evidence["migrations_unchanged"]}\n')
                if cleanup:
                    report.write(f'- Owned resources removed: {evidence.get("container_removed", False) and evidence.get("volume_removed", False)}\n')
        print(f'Evidence: {output / "evidence.json"}', flush=True)
        if container_id or volume_created:
            print(f'QA container: {name}; volume: {volume}; loopback port: {port}; cleanup={cleanup}.', flush=True)
        if not had_error:
            if not evidence['migrations_unchanged']:
                raise RuntimeError('Migration bytes changed during verification')
            if cleanup_errors:
                raise RuntimeError('Owned QA cleanup failed: ' + ', '.join(cleanup_errors))


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--task-id', default='S4-01B-FIX-01', choices=['S4-07-A', 'S4-06-A', 'S4-05-A', 'S4-01B-FIX-01', 'S4-01B-FIX-03', 'S4-01B-FIX-03-INTEGRATION', 'S4-01B-FIX-06', 'S4-01B-FIX-06-CI'])
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--concurrency-only', action='store_true', help='Run the MySQL concurrency suite three times')
    modes.add_argument('--mysql-only', action='store_true', help='Run all MySQL tests without repeating Unit/H2 or build')
    parser.add_argument('--test-class', action='append', default=[], help='Target a MySQL JUnit class (requires --mysql-only)')
    parser.add_argument('--cleanup', action='store_true', help='Remove only this run\'s container and volume after testing')
    parser.add_argument('--browser-command-json', type=lambda raw: browser_argv(json.loads(raw)), default=None, help='Private child argv JSON array; requires --mysql-only and selects the browser harness')
    args = parser.parse_args()
    main(args.task_id, args.concurrency_only, args.mysql_only, args.cleanup, args.test_class, args.browser_command_json)
