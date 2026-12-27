/**
 * Unit tests for scripts/rollout.sh and scripts/rollback.sh using stubbed
 * docker/curl commands in a temporary directory (never touches production).
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const PROJECT_ROOT = process.cwd();
const ROLLOUT = path.join(PROJECT_ROOT, 'scripts/rollout.sh');
const ROLLBACK = path.join(PROJECT_ROOT, 'scripts/rollback.sh');

function makeStubBin(dir: string, opts: { healthOk?: boolean; failDomains?: boolean } = {}) {
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const dockerLog = path.join(dir, 'docker.log');

  // Stub docker: logs every invocation and simulates running containers + images
  fs.writeFileSync(
    path.join(binDir, 'docker'),
    `#!/bin/bash
echo "docker $*" >> "${dockerLog}"
case "$1" in
  inspect)
    if [ "$3" = "{{.State.Running}}" ]; then
      if [ "$4" = "makeanon-postgres" ]; then echo "false"; else echo "true"; fi
      exit 0
    fi
    if [ "$3" = "{{.Image}}" ]; then echo "sha256:prev-$4"; exit 0; fi
    ;;
  image) exit 0 ;;
  tag|rmi|exec|compose) exit 0 ;;
esac
exit 0
`,
    { mode: 0o755 }
  );

  // Stub curl: controls smoke-check outcome
  fs.writeFileSync(
    path.join(binDir, 'curl'),
    `#!/bin/bash
url="\${@: -1}"
if echo "$url" | grep -q "/health"; then
  ${opts.healthOk === false ? 'exit 1' : 'echo \'{"success":true,"status":"healthy"}\'; exit 0'}
fi
if echo "$url" | grep -q "/domains"; then
  ${opts.failDomains ? 'exit 1' : 'echo \'{"success":true,"data":[]}\'; exit 0'}
fi
if echo "$url" | grep -q "/docs.json"; then
  echo '{"paths":{"/alias":{}}}'
  exit 0
fi
exit 0
`,
    { mode: 0o755 }
  );

  return { binDir, dockerLog };
}

describe('rollout.sh & rollback.sh', () => {
  let tmpDir: string;
  let envFile: string;
  let releasesDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'makeanon-rollout-test-'));
    envFile = path.join(tmpDir, '.env.docker');
    releasesDir = path.join(tmpDir, 'releases');
    fs.writeFileSync(
      envFile,
      [
        'DB_PASSWORD=testpass',
        'JWT_SECRET=test-jwt-secret-of-sufficient-length',
        'MASTER_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        'PUBLIC_IP=127.0.0.1',
      ].join('\n')
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects rollout when required env vars are missing', () => {
    const badEnv = path.join(tmpDir, 'bad.env');
    fs.writeFileSync(badEnv, 'DB_PASSWORD=onlyone\n');

    expect(() =>
      execFileSync('bash', [ROLLOUT, '--dry-run', '--allow-dirty'], {
        env: {
          ...process.env,
          ENV_FILE: badEnv,
          RELEASES_DIR: releasesDir,
          DB_PASSWORD: '',
          JWT_SECRET: '',
          MASTER_ENCRYPTION_KEY: '',
          PUBLIC_IP: '',
        },
        stdio: 'pipe',
      })
    ).toThrow();
  });

  it('passes --dry-run without mutating Docker or creating manifests', () => {
    const out = execFileSync('bash', [ROLLOUT, '--dry-run', '--allow-dirty'], {
      env: { ...process.env, ENV_FILE: envFile, RELEASES_DIR: releasesDir },
      encoding: 'utf8',
    });

    expect(out).toContain('[DRY RUN]');
    expect(fs.existsSync(releasesDir)).toBe(false);
  });

  it('snapshots images, writes release manifest, and passes smoke checks on healthy rollout', () => {
    const { binDir, dockerLog } = makeStubBin(tmpDir, { healthOk: true });
    const out = execFileSync('bash', [ROLLOUT, '--skip-tests', '--allow-dirty'], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        ENV_FILE: envFile,
        RELEASES_DIR: releasesDir,
      },
      encoding: 'utf8',
    });

    expect(out).toContain('Smoke checks passed');
    expect(fs.existsSync(path.join(releasesDir, 'latest.env'))).toBe(true);

    const log = fs.readFileSync(dockerLog, 'utf8');
    expect(log).toContain('docker tag sha256:prev-makeanon-app makeanon-app:rollback-');
    expect(log).toContain('docker compose --env-file');

    const listOut = execFileSync('bash', [ROLLBACK, '--list'], {
      env: { ...process.env, RELEASES_DIR: releasesDir },
      encoding: 'utf8',
    });
    expect(listOut).toContain('Available rollback snapshots');
  });

  it('automatically triggers rollback when post-deploy smoke checks fail', () => {
    const { binDir, dockerLog } = makeStubBin(tmpDir, { healthOk: true, failDomains: true });

    let failed = false;
    try {
      execFileSync('bash', [ROLLOUT, '--skip-tests', '--allow-dirty'], {
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          ENV_FILE: envFile,
          RELEASES_DIR: releasesDir,
        },
        stdio: 'pipe',
      });
    } catch {
      failed = true;
    }

    expect(failed).toBe(true);
    const log = fs.readFileSync(dockerLog, 'utf8');
    // Rollback re-tagged the rollback snapshot back to :latest and force-recreated containers
    expect(log).toMatch(/docker tag makeanon-app:rollback-\S+ makeanon-app:latest/);
    expect(log).toContain('--force-recreate app haraka');
  });

  it('passes RESTART_APP=false to restore.sh when rollback.sh runs with --restore-db', () => {
    const { binDir } = makeStubBin(tmpDir, { healthOk: true });
    const scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.copyFileSync(ROLLBACK, path.join(scriptsDir, 'rollback.sh'));

    const restoreLog = path.join(tmpDir, 'restore.log');
    fs.writeFileSync(
      path.join(scriptsDir, 'restore.sh'),
      `#!/bin/bash\necho "RESTART_APP=\${RESTART_APP:-unset} $*" > "${restoreLog}"\n`,
      { mode: 0o755 }
    );

    const backupFile = path.join(tmpDir, 'backup.sql.gz');
    fs.writeFileSync(backupFile, 'stub');
    fs.mkdirSync(releasesDir, { recursive: true });
    fs.writeFileSync(
      path.join(releasesDir, 'latest.env'),
      [
        'RELEASE_ID="test-rel"',
        'APP_ROLLBACK_IMAGE="makeanon-app:rollback-test"',
        `BACKUP_FILE="${backupFile}"`,
      ].join('\n')
    );

    execFileSync('bash', [path.join(scriptsDir, 'rollback.sh'), '--auto', '--restore-db'], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        ENV_FILE: envFile,
        RELEASES_DIR: releasesDir,
      },
      stdio: 'pipe',
    });

    expect(fs.readFileSync(restoreLog, 'utf8').trim()).toBe(`RESTART_APP=false ${backupFile}`);
  });
});
