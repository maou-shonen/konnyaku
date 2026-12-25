// mise run release 0.9.1 "What changed"
// Sets the version and pushes its tag; GitHub Actions then builds, signs and publishes it.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

process.chdir(import.meta.dirname);
const CARGO = 'src-tauri/Cargo.toml';
const [version, notes] = process.argv.slice(2);
const stop = (why) => { console.error(why); process.exit(1); };
const run = (file, ...list) => execFileSync(file, list, { stdio: 'inherit' });
const git = (...list) => execFileSync('git', list, { encoding: 'utf8' }).trim();

const cargo = readFileSync(CARGO, 'utf8');
const current = /^version = "(.+)"/m.exec(cargo)[1];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '') || version.localeCompare(current, 'en', { numeric: true }) <= 0) stop(`Give a version newer than ${current}`);
if (!notes) stop('Say what changed, for the people who get the update');
if (git('branch', '--show-current') !== 'main') stop('Release from the main branch');
if (git('status', '--porcelain')) stop('Commit your changes first');

run(process.execPath, '--test');
writeFileSync(CARGO, cargo.replace(/^version = ".+"/m, `version = "${version}"`));
run('cargo', 'update', '--workspace', '--offline', '--manifest-path', CARGO); // the lock file repeats the version
run('git', 'commit', '-am', `Release ${version}`);
run('git', 'tag', '-a', `v${version}`, '-m', notes);
run('git', 'push', '--atomic', 'origin', 'main', `v${version}`);
console.log('Pushed. Follow it with: gh run watch');
