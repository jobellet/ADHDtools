// The Android download on GitHub must always be signed with the same key, or phones refuse the update.
// The key is a GitHub secret: only pushes to main may load it. See docs/android.md.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts/ci-android-signing.sh');

function runScript(secrets, check) {
  const dir = mkdtempSync(join(tmpdir(), 'adhd-signing-'));
  const env = { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_ENV: join(dir, 'env'), GITHUB_OUTPUT: join(dir, 'out'), ...secrets };
  writeFileSync(env.GITHUB_ENV, '');
  writeFileSync(env.GITHUB_OUTPUT, '');
  try {
    const result = spawnSync('bash', [SCRIPT], { env, encoding: 'utf8' });
    check({ dir, result, env: readFileSync(env.GITHUB_ENV, 'utf8'), out: readFileSync(env.GITHUB_OUTPUT, 'utf8') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Android release signing in CI', { skip: process.platform === 'win32' }, () => {
  it('writes the key and points Gradle to it, without printing the password', () => {
    const key = Buffer.from([0, 1, 2, 250, 255]);
    // `base64` on Linux wraps its lines: the secret can contain newlines.
    const wrapped = `${key.toString('base64').slice(0, 4)}\n${key.toString('base64').slice(4)}\n`;
    runScript({ KEYSTORE_BASE64: wrapped, KEYSTORE_PASSWORD: 'p-w_1' }, ({ dir, result, env, out }) => {
      assert.equal(result.status, 0, result.stderr);
      const props = join(dir, 'android-signing/signing.properties');
      assert.deepEqual(readFileSync(join(dir, 'android-signing/release.jks')), key);
      assert.equal(readFileSync(props, 'utf8'),
        `storeFile=${dir}/android-signing/release.jks\nstorePassword=p-w_1\nkeyAlias=adhdtools\nkeyPassword=p-w_1\n`);
      assert.equal(statSync(props).mode & 0o077, 0, 'only the runner user may read the key');
      assert.equal(env, `ADHD_ANDROID_SIGNING=${props}\n`);
      assert.equal(out, 'ready=true\n');
      assert.ok(!(result.stdout + result.stderr).includes('p-w_1'));
    });
  });

  it('warns and does not mark the build as publishable when a secret is missing', () => {
    for (const secrets of [{}, { KEYSTORE_BASE64: 'AAEC' }, { KEYSTORE_PASSWORD: 'x' }]) {
      runScript(secrets, ({ dir, result, env, out }) => {
        assert.equal(result.status, 0);
        assert.match(result.stdout, /^::warning /);
        assert.equal(env + out, '');
        assert.ok(!existsSync(join(dir, 'android-signing')));
      });
    }
  });

  it('loads the key only for main and publishes only a signed APK', () => {
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const steps = ci.split(/^ {6}- /m);
    const withKey = steps.filter(step => step.includes('secrets.ANDROID_'));
    assert.equal(withKey.length, 1, 'one step reads the key');
    assert.match(withKey[0], /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
    const publish = steps.filter(step => step.includes('action-gh-release') && step.includes('.apk'));
    assert.equal(publish.length, 1);
    assert.match(publish[0], /if: steps\.signing\.outputs\.ready == 'true'/);
  });
});
