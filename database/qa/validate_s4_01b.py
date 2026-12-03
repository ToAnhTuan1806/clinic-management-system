"""S4-01B-FIX-01: isolated MySQL 8.4, V14 fresh/upgrade and backend regression.

Uses the existing QA database naming, Flyway guards and JUnit report reader.
Keeps the owned container and volume for inspection; never removes existing resources.
"""

import json
import os
import secrets
import socket
import subprocess
import time
import uuid

from validate_d12 import BACKEND, ROOT, junit, migration_hashes


def main(task_id='S4-01B-FIX-01', concurrency_only=False):
    suffix = uuid.uuid4().hex[:12]
    name = 'clinic-s4-01b-' + suffix
    volume = name + '-data'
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
                                  'SPRING_', 'JWT_', 'MYSQL_', 'COMPOSE_', 'CLINIC_', 'CORS_'))}
    env.update(MYSQL_ROOT_PASSWORD=secrets.token_urlsafe(32), MYSQL_PASSWORD=secrets.token_urlsafe(32),
               MYSQL_USER='clinic_app', MYSQL_TEST_MIGRATIONS_LOCATION='classpath:db/migration')
    env.update(DB_USERNAME=env['MYSQL_USER'], DB_PASSWORD=env['MYSQL_PASSWORD'])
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
    try:
        require(run(['docker', 'info']), 'BLOCKED: Docker Engine unavailable. Start Docker Desktop with Linux containers, then rerun.')
        require(run(['docker', 'image', 'inspect', 'mysql:8.4']), 'Missing mysql:8.4. Run docker pull mysql:8.4, then rerun.')
        for kind, resource in [('container', name), ('volume', volume)]:
            if run(['docker', kind, 'inspect', resource]).returncode == 0:
                raise RuntimeError('Refusing an existing QA resource: ' + resource)
        require(run(['docker', 'run', '-d', '--pull=never', '--name', name,
                     '--label', f'clinic.qa.task={task_id}', '-p', f'127.0.0.1:{port}:3306',
                     '-v', volume + ':/var/lib/mysql', '-e', 'MYSQL_ROOT_PASSWORD',
                     '-e', 'MYSQL_PASSWORD', '-e', 'MYSQL_USER', '-e', f'MYSQL_DATABASE={schemas["DB_URL"]}',
                     'mysql:8.4', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_0900_ai_ci',
                     '--default-time-zone=+00:00']), 'Cannot launch owned MySQL container')
        started = evidence['created'] = True
        root_sql = ['docker', 'exec', '-i', name, 'sh', '-c',
                    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --protocol=TCP -h 127.0.0.1 -uroot -NB']
        for _ in range(60):
            ready = run(root_sql, input='SELECT VERSION(), @@global.time_zone, @@collation_server;')
            if ready.returncode == 0:
                version, timezone, collation = ready.stdout.strip().split('\t')
                assert version.startswith('8.4.'), version
                assert timezone == '+00:00', timezone
                assert collation == 'utf8mb4_0900_ai_ci', collation
                evidence['mysql_version'] = version
                break
            time.sleep(2)
        else:
            raise RuntimeError('MySQL readiness timed out')
        sql = '\n'.join(f"CREATE DATABASE {schema} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci; "
                        f"GRANT ALL ON {schema}.* TO 'clinic_app'@'%';"
                        for key, schema in schemas.items() if key != 'DB_URL')
        require(run(root_sql, input=sql), 'Cannot provision isolated QA schemas')

        gradle = ['cmd', '/c', str(BACKEND / 'gradlew.bat')] if os.name == 'nt' else ['sh', str(BACKEND / 'gradlew')]
        tasks = ('mysqlTest',) * 3 if concurrency_only else ('test', 'mysqlTest')
        for iteration, task in enumerate(tasks, 1):
            print(f'Running Gradle {task} (--rerun-tasks)', flush=True)
            selection = ['--tests', 'com.clinicmanagement.MySqlAppointmentConcurrencyTest'] if concurrency_only else []
            result = run(gradle + ['--no-daemon', '--rerun-tasks', task] + selection)
            log = result.stdout + result.stderr
            for secret in (env['MYSQL_PASSWORD'], env['MYSQL_ROOT_PASSWORD']):
                log = log.replace(secret, '[REDACTED]')
            key = f'{task}-{iteration}' if concurrency_only else task
            (output / (key + '.log')).write_text(log, encoding='utf-8')
            require(result, f'{task} failed; see {output / (key + ".log")}')
            evidence[key] = junit(task)
            print(f'{key}: {evidence[key]}', flush=True)
            assert evidence[key]['fail'] == evidence[key]['skipped'] == 0
        if concurrency_only:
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
    except Exception as error:
        evidence.update(status='BLOCKED' if not started else 'FAIL', reason=str(error))
        raise
    finally:
        if started:
            evidence['stopped'] = run(['docker', 'stop', '--timeout', '30', name]).returncode == 0
        evidence['migrations_unchanged'] = migration_hashes() == hashes
        if not evidence['migrations_unchanged'] or (started and not evidence['stopped']):
            evidence['status'] = 'FAIL'
        (output / 'evidence.json').write_text(json.dumps(evidence, indent=2), encoding='utf-8')
        print(f'Evidence: {output / "evidence.json"}', flush=True)
        if started:
            print(f'Created container: {name}; volume: {volume}; loopback port: {port}. Retained for inspection.', flush=True)
        assert evidence['migrations_unchanged'], 'Migration bytes changed during verification'
        if started and not evidence['stopped']:
            raise RuntimeError('Could not stop owned QA container: ' + name)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--task-id', default='S4-01B-FIX-01', choices=['S4-01B-FIX-01', 'S4-01B-FIX-03', 'S4-01B-FIX-03-INTEGRATION'])
    parser.add_argument('--concurrency-only', action='store_true', help='Run the MySQL concurrency suite three times')
    args = parser.parse_args()
    main(args.task_id, args.concurrency_only)
