'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkPersonalAuth, lookupEmail, authFor } = require('../scripts/clasp-auth');
const { login: signInTo, status } = require('../scripts/clasp-login');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorenest-auth-'));
  const authFile = path.join(dir, 'chorenest.clasprc.json');
  const accountFile = path.join(dir, 'account.json');
  return { dir, authFile, accountFile };
}
const login = (file) => fs.writeFileSync(file, JSON.stringify({ tokens: { default: { refresh_token: 'SECRET-REFRESH', access_token: 'SECRET-ACCESS' } } }));
const pin = (file, email) => fs.writeFileSync(file, JSON.stringify({ email }));
const whoIs = (email, loggedIn = true) => () => ({ status: 0, stdout: JSON.stringify({ loggedIn, email, clientId: 'x' }) });

test('a missing credential file, an empty one or an unpinned one all fail closed without calling clasp', () => {
  const { dir, authFile, accountFile } = scratch();
  const calls = [];
  const run = (args) => { calls.push(args); return whoIs('me@gmail.com')(); };
  try {
    assert.match(checkPersonalAuth({ run, authFile, accountFile }).reason, /no personal clasp credentials/);
    fs.writeFileSync(authFile, '{}');
    assert.match(checkPersonalAuth({ run, authFile, accountFile }).reason, /holds no login/);
    fs.writeFileSync(authFile, 'not json');
    assert.match(checkPersonalAuth({ run, authFile, accountFile }).reason, /holds no login/);
    login(authFile);
    assert.match(checkPersonalAuth({ run, authFile, accountFile }).reason, /never recorded/);
    assert.deepEqual(calls, [], 'no network call until a login and a pinned account exist');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the personal login is accepted only when it still belongs to the recorded account', () => {
  const { dir, authFile, accountFile } = scratch();
  try {
    login(authFile);
    pin(accountFile, 'Me@Gmail.com');
    const seen = [];
    const result = checkPersonalAuth({ authFile, accountFile, run: (args) => { seen.push(args); return whoIs('me@gmail.com')(); } });
    assert.deepEqual(result, { ok: true, email: 'me@gmail.com', label: 'DEV' });
    assert.deepEqual(seen[0].slice(0, 2), ['--auth', authFile], 'the lookup uses the personal file, never the machine default');
    assert.match(checkPersonalAuth({ authFile, accountFile, run: whoIs('work@company.example') }).reason, /different account/);
    assert.match(checkPersonalAuth({ authFile, accountFile, run: whoIs(undefined) }).reason, /expired or revoked/);
    assert.match(checkPersonalAuth({ authFile, accountFile, run: whoIs('me@gmail.com', false) }).reason, /expired or revoked/);
    assert.match(checkPersonalAuth({ authFile, accountFile, run: () => ({ status: 1, stdout: '' }) }).reason, /expired or revoked/);
    assert.match(checkPersonalAuth({ authFile, accountFile, run: () => ({ status: 0, stdout: 'garbage' }) }).reason, /expired or revoked/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('failure messages never contain tokens', () => {
  const { dir, authFile, accountFile } = scratch();
  try {
    login(authFile);
    pin(accountFile, 'me@gmail.com');
    for (const run of [whoIs('work@company.example'), whoIs(undefined)]) {
      const text = JSON.stringify(checkPersonalAuth({ authFile, accountFile, run }));
      assert.doesNotMatch(text, /SECRET/);
    }
    assert.equal(lookupEmail(() => ({ status: 0, stdout: JSON.stringify({ loggedIn: true, email: 'A@B.C' }) }), authFile), 'a@b.c');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('push and deploy stop with the login instruction when personal credentials are missing, before any clasp call', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorenest-noauth-'));
  try {
    for (const entry of ['scripts', 'src', 'package.json']) fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
    fs.rmSync(path.join(dir, 'src', 'backend', 'EditorTools.js'), { force: true }); // a PROD deploy refuses the wrappers first
    for (const env of ['DEV', 'PROD']) {
      fs.writeFileSync(path.join(dir, `.clasp.${env.toLowerCase()}.json`), JSON.stringify({ environment: env, scriptId: `FAKE${env}${env}${env}`, rootDir: 'src' }));
    }
    for (const [env, action] of [['dev', 'push'], ['dev', 'deploy'], ['prod', 'push'], ['prod', 'deploy']]) {
      const result = spawnSync(process.execPath, ['scripts/clasp-env.js', env, action], { cwd: dir, encoding: 'utf8' });
      const output = result.stderr + result.stdout;
      assert.equal(result.status, 1, `${env} ${action}`);
      assert.match(output, env === 'prod' ? /no PROD clasp credentials[\s\S]*npm run login:prod/ : /no personal clasp credentials[\s\S]*npm run login"/);
      assert.doesNotMatch(output, /not installed|PRODUCTION DEPLOYMENT/, 'stops before clasp or the PROD prompt');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('push and deploy refuse an unusable or shared config with its exact message, before the login check or any clasp call', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorenest-config-'));
  try {
    for (const entry of ['scripts', 'src', 'package.json']) fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true });
    fs.rmSync(path.join(dir, 'src', 'backend', 'EditorTools.js'), { force: true });
    const dev = { environment: 'DEV', scriptId: 'FAKEDEV', rootDir: 'src' };
    const prod = { environment: 'PROD', scriptId: 'FAKEPROD', rootDir: 'src' };
    for (const [env, action, configs, message] of [
      ['dev', 'push', [dev, { ...prod, scriptId: 'FAKEDEV' }], '.clasp.dev.json and .clasp.prod.json point at the same scriptId.'],
      ['prod', 'deploy', [{ ...dev, deploymentId: 'D1' }, { ...prod, deploymentId: 'D1' }], '.clasp.dev.json and .clasp.prod.json share the same deploymentId.'],
      ['dev', 'deploy', [null, prod], '.clasp.dev.json must hold a JSON object.'],
      ['prod', 'push', [dev, ['PROD']], '.clasp.prod.json must hold a JSON object.'],
    ]) {
      fs.writeFileSync(path.join(dir, '.clasp.dev.json'), JSON.stringify(configs[0]));
      fs.writeFileSync(path.join(dir, '.clasp.prod.json'), JSON.stringify(configs[1]));
      const result = spawnSync(process.execPath, ['scripts/clasp-env.js', env, action], { cwd: dir, encoding: 'utf8' });
      assert.equal(result.status, 1, `${env} ${action}`);
      assert.equal(result.stderr.trim(), `Error: ${message}`);
      assert.doesNotMatch(result.stdout, /clasp account/, 'stops before the login check');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('every clasp call from the push script names the personal credential file; nothing falls back to the home file', () => {
  const env = read('scripts/clasp-env.js');
  assert.match(env, /'--auth', authFor\(env\)\.authFile/);
  assert.equal((env.match(/spawnSync\(/g) || []).length - (env.match(/spawnSync\(process\.execPath, \[bin, '--auth'/g) || []).length, 1, 'only git runs without --auth');
  const login = read('scripts/clasp-login.js');
  assert.match(login, /'--auth', authFile, 'login'/);
  for (const text of [env, login, read('scripts/clasp-auth.js')]) {
    assert.doesNotMatch(text, /console\.(log|error)\([^)]*(refresh_token|access_token|id_token|client_secret)/);
    assert.doesNotMatch(text, /--adc|clasprc\.json'\)\s*,\s*JSON\.stringify/);
  }
  assert.doesNotMatch(read('package.json'), /"login": "clasp login"/);
  assert.match(read('package.json'), /"login": "node scripts\/clasp-login\.js"/);
});

test('PROD uses its own credential file and a different Google account from DEV', () => {
  const { dir, authFile, accountFile } = scratch();
  const devAccount = path.join(dir, 'account-dev.json');
  try {
    login(authFile);
    pin(accountFile, 'prod@gmail.com');
    const seen = [];
    const run = (args) => { seen.push(args); return whoIs('prod@gmail.com')(); };
    assert.deepEqual(checkPersonalAuth({ environment: 'prod', authFile, accountFile, otherAccountFile: devAccount, run }), { ok: true, email: 'prod@gmail.com', label: 'PROD' });
    assert.deepEqual(seen[0].slice(0, 2), ['--auth', authFile]);
    pin(devAccount, 'Prod@Gmail.com');
    assert.match(checkPersonalAuth({ environment: 'prod', authFile, accountFile, otherAccountFile: devAccount, run }).reason, /two different Google accounts/);
    pin(devAccount, 'me@gmail.com');
    assert.equal(checkPersonalAuth({ environment: 'prod', authFile, accountFile, otherAccountFile: devAccount, run }).ok, true);
    assert.match(checkPersonalAuth({ environment: 'prod', authFile, accountFile, otherAccountFile: devAccount, run: whoIs('work@company.example') }).reason, /different account than the one recorded.*npm run login:prod/);
    const files = require('../scripts/clasp-auth');
    assert.notEqual(files.authFor('prod').authFile, files.authFor('dev').authFile);
    assert.equal(files.authFor('dev').authFile, files.AUTH_FILE, 'the existing DEV credentials are untouched');
    assert.match(read('package.json'), /"login:prod": "node scripts\/clasp-login\.js --prod"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('credential files are gitignored', () => {
  const lines = read('.gitignore').split(/\r?\n/).map((line) => line.trim());
  assert.ok(lines.includes('.clasp-auth/'));
  assert.ok(lines.includes('*.clasprc.json'));
  assert.ok(lines.includes('.clasprc.json'));
});

// ---------- login and status, with temporary credentials and a fake clasp (no real sign-in, no network) ----------

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chorenest-login-'));
  const dir = path.join(root, '.clasp-auth');
  fs.mkdirSync(dir);
  const home = path.join(root, 'home.clasprc.json');
  const store = (refresh) => JSON.stringify({ tokens: { default: { refresh_token: refresh, access_token: 'SECRET-ACCESS' } } });
  return {
    root, dir, home,
    dev: authFor('dev', dir),
    prod: authFor('prod', dir),
    seed(target, refresh, email) {
      fs.writeFileSync(target.authFile, store(refresh));
      if (email) fs.writeFileSync(target.accountFile, JSON.stringify({ email }));
    },
    // A fake "clasp login": writes the tokens the browser would have produced; `who` answers show-authorized-user.
    run(refresh, who) {
      return {
        signIn: (authFile) => { fs.writeFileSync(authFile, store(refresh)); return 0; },
        run: () => ({ status: who ? 0 : 1, stdout: JSON.stringify({ loggedIn: Boolean(who), email: who }) }),
        log: () => {},
      };
    },
  };
}
const exists = (file) => fs.existsSync(file);

test('login records the account in the environment\'s own files and leaves the other environment alone', () => {
  const w = workspace();
  try {
    w.seed(w.dev, 'DEV-REFRESH', 'dev@gmail.com');
    signInTo('prod', { dir: w.dir, home: w.home, ...w.run('PROD-REFRESH', 'prod@gmail.com') });
    assert.deepEqual(JSON.parse(fs.readFileSync(w.prod.accountFile, 'utf8')), { email: 'prod@gmail.com' });
    assert.match(fs.readFileSync(w.dev.authFile, 'utf8'), /DEV-REFRESH/, 'the DEV credentials are untouched');
    assert.deepEqual(JSON.parse(fs.readFileSync(w.dev.accountFile, 'utf8')), { email: 'dev@gmail.com' });
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('reverse isolation: a DEV login as the PROD account is refused and discarded; so is the same for PROD as DEV', () => {
  for (const [env, other, who] of [['dev', 'prod', 'Same@Gmail.com'], ['prod', 'dev', 'same@gmail.com']]) {
    const w = workspace();
    try {
      w.seed(w[other], 'OTHER-REFRESH', 'same@gmail.com');
      assert.throws(() => signInTo(env, { dir: w.dir, home: w.home, ...w.run('NEW-REFRESH', who.toLowerCase()) }), /two different Google accounts/);
      assert.ok(!exists(w[env].authFile) && !exists(w[env].accountFile), 'the new credentials are discarded');
      assert.ok(exists(w[other].authFile) && exists(w[other].accountFile), 'the other environment keeps its own');
    } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
  }
  // and the push-time check refuses a pinned pair that ended up identical, in either direction
  const w = workspace();
  try {
    w.seed(w.dev, 'A', 'same@gmail.com');
    w.seed(w.prod, 'B', 'same@gmail.com');
    for (const environment of ['dev', 'prod']) {
      const result = checkPersonalAuth({ environment, dir: w.dir, run: whoIs('same@gmail.com') });
      assert.equal(result.ok, false, environment);
      assert.match(result.reason, /two different Google accounts/);
    }
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('a login that repeats a stored refresh token (machine-wide or the other environment) is discarded', () => {
  for (const holder of ['home', 'other']) {
    const w = workspace();
    try {
      if (holder === 'home') fs.writeFileSync(w.home, JSON.stringify({ tokens: { work: { refresh_token: 'SHARED' } } }));
      else w.seed(w.dev, 'SHARED', 'dev@gmail.com');
      assert.throws(() => signInTo('prod', { dir: w.dir, home: w.home, ...w.run('SHARED', 'prod@gmail.com') }), /identical to one already stored/);
      assert.ok(!exists(w.prod.authFile) && !exists(w.prod.accountFile), holder);
      if (holder === 'other') assert.match(fs.readFileSync(w.dev.authFile, 'utf8'), /SHARED/, 'the original owner is kept');
    } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
  }
});

test('a failed or unreadable sign-in records nothing and discards the credentials', () => {
  const w = workspace();
  try {
    assert.throws(() => signInTo('prod', { dir: w.dir, home: w.home, ...w.run('X', 'x@gmail.com'), signIn: () => 1 }), /did not complete/);
    assert.ok(!exists(w.prod.accountFile));
    assert.throws(() => signInTo('prod', { dir: w.dir, home: w.home, ...w.run('X', null) }), /e-mail could not be read/);
    assert.ok(!exists(w.prod.authFile) && !exists(w.prod.accountFile));
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('status: PROD is "not set up yet" only when its credentials are absent; invalid PROD credentials are an error', () => {
  const w = workspace();
  const ok = (email) => ({ dir: w.dir, run: () => ({ status: 0, stdout: JSON.stringify({ loggedIn: true, email }) }) });
  try {
    w.seed(w.dev, 'D', 'dev@gmail.com');
    let report = status(ok('dev@gmail.com'));
    assert.deepEqual(report.errors, []);
    assert.match(report.lines.join('\n'), /\(DEV\): dev@gmail\.com[\s\S]*\(PROD\): not set up yet/);

    fs.writeFileSync(w.prod.authFile, '{}'); // present but holds no login
    report = status(ok('dev@gmail.com'));
    assert.doesNotMatch(report.lines.join('\n'), /not set up yet/);
    assert.match(report.errors.join('\n'), /PROD: .*holds no login[\s\S]*npm run login:prod/);

    w.seed(w.prod, 'P'); // a login that was never recorded
    assert.match(status(ok('dev@gmail.com')).errors.join('\n'), /PROD: .*never recorded/);

    w.seed(w.prod, 'P', 'prod@gmail.com'); // expired or revoked
    assert.match(status({ dir: w.dir, run: () => ({ status: 1, stdout: '' }) }).errors.join('\n'), /PROD: .*expired or revoked/);

    assert.deepEqual(status({ dir: w.dir, run: (args) => ({ status: 0, stdout: JSON.stringify({ loggedIn: true, email: args.includes(w.prod.authFile) ? 'prod@gmail.com' : 'dev@gmail.com' }) }) }).errors, []);
    assert.doesNotMatch(JSON.stringify(report), /SECRET/);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('login:status exits non-zero when credentials are missing or invalid', () => {
  const w = workspace();
  try {
    // The real command, pointed at an empty temporary copy of the scripts: no real credentials, no network.
    fs.cpSync(path.join(ROOT, 'scripts'), path.join(w.root, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(w.root, '.clasp-auth'), { recursive: true });
    const run = () => spawnSync(process.execPath, ['scripts/clasp-login.js', '--status'], { cwd: w.root, encoding: 'utf8' });
    assert.equal(run().status, 1, 'DEV missing is an error');
    fs.writeFileSync(path.join(w.root, '.clasp-auth', 'chorenest-prod.clasprc.json'), '{}');
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /PROD: .*npm run login:prod/);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('the push script stops unless Git can name HEAD and report the working tree', () => {
  const { gitState } = require('../scripts/clasp-env');
  const answers = (head, status) => (args) => (args[0] === 'rev-parse' ? head : status);
  const ok = (stdout) => ({ status: 0, stdout });
  assert.deepEqual(gitState(answers(ok('abc1234\n'), ok(''))), { commit: 'abc1234', status: '' });
  assert.deepEqual(gitState(answers(ok('abc1234\n'), ok(' M src/backend/Code.js\n'))), { commit: 'abc1234', status: 'M src/backend/Code.js' }, 'a dirty tree is reported, not hidden');
  for (const [label, head, status] of [
    ['no commit yet', { status: 128, stdout: '' }, ok('')],
    ['status fails', ok('abc1234\n'), { status: 128, stdout: '' }],
    ['git is not installed', { status: null, stdout: null, error: new Error('ENOENT') }, { status: null, stdout: null }],
    ['an empty answer for HEAD', ok('\n'), ok('')],
  ]) assert.equal(gitState(answers(head, status)), null, label);
  const source = read('scripts/clasp-env.js');
  const guard = source.indexOf('const git = gitState();');
  assert.ok(guard !== -1 && /if \(!git\) fail\(/.test(source.slice(guard, guard + 160)), 'a failed read ends the run');
  assert.ok(guard < source.indexOf("runClasp(env, ['push', '--force'])"), 'and it does so before anything is pushed');
  assert.ok(guard > source.indexOf('checkPersonalAuth('), 'after the login check, so the order of the existing guards is unchanged');
  assert.doesNotMatch(source, /commit \|\| 'uncommitted'/, 'a deployment is never labelled "uncommitted"');
});
