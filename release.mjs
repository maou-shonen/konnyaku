// mise run release 0.9.1 "What changed"            builds and signs the installer
// mise run release 0.9.1 "What changed" --publish  also puts it on GitHub, where installed copies find it
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';

process.chdir(import.meta.dirname);
const REPO = 'maou-shonen/konnyaku';
const CARGO = 'src-tauri/Cargo.toml';
const args = process.argv.slice(2);
const publish = args.includes('--publish');
const [version, notes = ''] = args.filter((a) => a !== '--publish');
const stop = (why) => { console.error(why); process.exit(1); };
const run = (file, list, env) => execFileSync(file, list, { stdio: 'inherit', env: { ...process.env, ...env } });

const cargo = readFileSync(CARGO, 'utf8');
const current = /^version = "(.+)"$/m.exec(cargo)[1];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) stop(`Give a version such as ${current}`);
if (version.localeCompare(current, 'en', { numeric: true }) < 0) stop(`${version} is older than ${current}`);

const dirty = () => execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
if (publish && dirty()) stop('Commit your changes first, so that the published source matches the program');

run(process.execPath, ['--test']);
writeFileSync(CARGO, cargo.replace(/^version = ".+"$/m, `version = "${version}"`));
run('cargo-tauri', ['build', '--config', '{"bundle":{"createUpdaterArtifacts":true}}'], {
  TAURI_SIGNING_PRIVATE_KEY: `${homedir()}/.tauri/konnyaku.key`,
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '',
  // Keeps this computer's user name and folders out of the published program.
  CARGO_ENCODED_RUSTFLAGS: [`--remap-path-prefix=${homedir()}\\.cargo=cargo`, `--remap-path-prefix=${process.cwd()}=konnyaku`].join('\x1f'),
});

const built = `src-tauri/target/release/bundle/nsis/Konnyaku_${version}_x64-setup.exe`;
const out = `src-tauri/target/release/publish/${version}`;
const name = `Konnyaku_${version}_x64-setup.exe`;
mkdirSync(out, { recursive: true });
copyFileSync(built, `${out}/${name}`);
writeFileSync(`${out}/latest.json`, JSON.stringify({
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: { 'windows-x86_64': { signature: readFileSync(`${built}.sig`, 'utf8'), url: `https://github.com/${REPO}/releases/download/v${version}/${name}` } },
}, null, 2));

const user = homedir().split(/[\\/]/).at(-1);
const exe = readFileSync('src-tauri/target/release/konnyaku.exe').toString('latin1').toLowerCase();
if (exe.includes(`\\users\\${user}\\`.toLowerCase())) stop('The program contains this computer\'s user folder; check CARGO_ENCODED_RUSTFLAGS above');

if (!publish) console.log(`Ready in ${out}. Nothing was published.`);
else {
  if (dirty()) run('git', ['commit', '-am', `Release ${version}`]); // only the version number has changed
  run('git', ['push']);
  run('gh', ['release', 'create', `v${version}`, `${out}/${name}`, `${out}/latest.json`, '--repo', REPO, '--title', version, '--notes', notes]);
}
