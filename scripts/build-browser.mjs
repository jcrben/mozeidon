// Build without a pre-existing chrome-addon/src or dependencies from another tree.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';

const root = realpathSync(resolve(import.meta.dirname, '..'));
const out = join(root, 'bx-dist');
const run = (cwd, bin, args) => execFileSync(bin, args, { cwd, stdio: 'inherit' });
const scratch = mkdtempSync(join(tmpdir(), 'browser-build-'));
const artifacts = ['bx-browser', 'firefox.xpi', 'chrome.zip'];
try {
  mkdirSync(out, { recursive: true });
  run(join(root,'cli'), 'go', ['build', '-mod=readonly', '-trimpath', '-o', join(scratch, 'bx-browser'), './cmd/bx-browser']);
  for (const [browser, archive] of [['firefox','firefox.xpi'], ['chrome','chrome.zip']]) {
    const src = join(root, browser + '-addon');
    const pin = readFileSync(join(src, '.nvmrc'), 'utf8').trim();
    if (process.versions.node !== pin) throw Error(`Run with Node ${pin}`);
    const tree = join(scratch, browser);
    mkdirSync(tree);
    for (const file of ['package.json','package-lock.json','tsconfig.json','webpack.config.js']) {
      cpSync(join(src, file), join(tree, file));
    }
    cpSync(join(root,'firefox-addon','src'), join(tree,'src'), {recursive:true});
    run(tree, 'npm', ['ci','--ignore-scripts','--no-audit','--no-fund','--prefer-offline']);
    run(tree, process.execPath, ['node_modules/webpack/bin/webpack.js','--devtool','false','--stats','errors-warnings']);
    const manifest = JSON.parse(readFileSync(join(src,'manifest.json'),'utf8'));
    const resources = browser === 'chrome' ? ['assets'] : ['icons', 'experiments'];
    // The independent image-capture branch uses interception. The BX tabs
    // package must not request either permission as part of this update.
    if (browser === 'firefox') {
      manifest.permissions = manifest.permissions.filter(p => !['webRequest','webRequestBlocking'].includes(p));
    }
    writeFileSync(join(tree,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    for (const resource of resources) cpSync(join(src, resource), join(tree,resource),{recursive:true});
    run(tree, 'zip', ['-qr', join(scratch,archive), 'manifest.json', 'dist/background.js', ...resources]);
    run(tree, 'unzip', ['-tq', join(scratch,archive)]);
  }
  const hashes = artifacts.map(file => {
    cpSync(join(scratch,file),join(out,file));
    return `${createHash('sha256').update(readFileSync(join(out,file))).digest('hex')}  ${file}`;
  });
  writeFileSync(join(out,'SHA256SUMS'),hashes.join('\n')+'\n');
  console.log(`Built ${artifacts.join(', ')} in ${out}`);
} finally {
  rmSync(scratch,{ recursive:true });
}
