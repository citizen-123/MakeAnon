/**
 * Unit tests for scripts/backup.sh using a stubbed docker binary in a
 * temporary directory (never touches production containers or backups).
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const PROJECT_ROOT = process.cwd();
const BACKUP = path.join(PROJECT_ROOT, 'scripts/backup.sh');

function makeStubDocker(
  dir: string,
  opts: { running?: boolean; dumpOutput?: string } = {}
): string {
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const dockerBin = path.join(binDir, 'docker');
  const dumpFile = path.join(dir, 'dump.sql');
  fs.writeFileSync(dumpFile, opts.dumpOutput ?? '');

  fs.writeFileSync(
    dockerBin,
    `#!/bin/bash
case "$1" in
  inspect)
    echo "${opts.running === false ? 'false' : 'true'}"
    exit 0
    ;;
  exec)
    cat "${dumpFile}"
    exit 0
    ;;
esac
exit 0
`,
    { mode: 0o755 }
  );

  return dockerBin;
}

function runBackup(dockerBin: string, backupDir: string) {
  // Exported function overrides PATH because backup.sh prepends /usr/bin for cron.
  return spawnSync(
    'bash',
    [
      '-c',
      `docker() { "${dockerBin}" "$@"; }; export -f docker; exec bash "$1" "$2"`,
      '_',
      BACKUP,
      backupDir,
    ],
    { encoding: 'utf8' }
  );
}

function seedBackups(backupDir: string, count: number): string[] {
  fs.mkdirSync(backupDir, { recursive: true });
  const names: string[] = [];
  for (let i = 1; i <= count; i++) {
    const name = `makeanon_202601${String(i).padStart(2, '0')}_000000.sql.gz`;
    fs.writeFileSync(path.join(backupDir, name), 'old');
    names.push(name);
  }
  return names;
}

describe('scripts/backup.sh', () => {
  let tmpDir: string;
  let backupDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'makeanon-backup-test-'));
    backupDir = path.join(tmpDir, 'backups');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('fails cleanly when postgres container is not running', () => {
    const dockerBin = makeStubDocker(tmpDir, { running: false });
    const res = runBackup(dockerBin, backupDir);

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('is not running');
    expect(fs.readdirSync(backupDir)).toEqual([]);
  });

  it('rejects truncated dump missing completion marker and cleans up .partial without rotating', () => {
    const seeded = seedBackups(backupDir, 15);
    const dockerBin = makeStubDocker(tmpDir, {
      running: true,
      dumpOutput: 'CREATE TABLE users (id int);\n',
    });

    const res = runBackup(dockerBin, backupDir);

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('PostgreSQL database dump complete');
    const files = fs.readdirSync(backupDir).sort();
    expect(files.some((f) => f.endsWith('.partial'))).toBe(false);
    expect(files).toEqual(seeded);
  });

  it('succeeds on valid dump, sets 0600 perms, and keeps only last 14 backups', () => {
    const seeded = seedBackups(backupDir, 15);
    const dockerBin = makeStubDocker(tmpDir, {
      running: true,
      dumpOutput:
        '-- PostgreSQL database dump\nCREATE TABLE users (id int);\n-- PostgreSQL database dump complete\n',
    });

    const res = runBackup(dockerBin, backupDir);

    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Backup complete!');

    const files = fs.readdirSync(backupDir).sort();
    expect(files.some((f) => f.endsWith('.partial'))).toBe(false);
    expect(files).toHaveLength(14);
    expect(files).not.toContain(seeded[0]);
    expect(files).not.toContain(seeded[1]);
    expect(files).toContain(seeded[2]);

    const newFile = files.find((f) => !seeded.includes(f));
    expect(newFile).toBeDefined();
    const mode = fs.statSync(path.join(backupDir, newFile!)).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});
