// Linux end-to-end rehearsal. The temporary browsers share a *new* registration
// directory with each other, never with existing desktop profiles.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const dist = realpathSync(resolve(import.meta.dirname, '../bx-dist'));
const input = name => {
  if (!process.env[name]?.startsWith('/')) throw Error(`Set ${name} to an absolute executable path`);
  return realpathSync(process.env[name]);
};
const firefox=input('BX_TEST_FIREFOX'), chrome=input('BX_TEST_CHROME'), native=input('MOZEIDON_NATIVE_APP');
// Explicit test mode: downstream consumers can also verify their own dispatcher.
const dispatcher=process.env.BX_TEST_DISPATCHER === undefined ? null : input('BX_TEST_DISPATCHER');
// Chromium creates a 46-byte SingletonSocket suffix under TMPDIR on Linux.
const scratch = realpathSync(tmpdir());
if (Buffer.byteLength(scratch) > 47) throw Error('Set TMPDIR to a short private scratch path for Chromium sockets');
const root = realpathSync(mkdtempSync(join(scratch,'bx-')));
function dir(...components) {
  const path=join(root,...components); mkdirSync(path,{recursive:true,mode:0o700});return path;
}
const config=dir('config'), records=join(config,'mozeidon_profiles');
const env={HOME:dir('home'),XDG_CONFIG_HOME:config,XDG_CACHE_HOME:dir('cache'),XDG_DATA_HOME:dir('data'),XDG_STATE_HOME:dir('state'),XDG_RUNTIME_DIR:dir('runtime'),TMPDIR:dir('tmp'),PATH:`${dist}:/usr/bin:/bin`,LANG:'C.UTF-8'};
const hostCopy=join(root,'mozeidon-native-app'), ledger=join(root,'hosts');
const nativeManifest={name:'mozeidon',description:'Isolated tab fixture',type:'stdio',path:join(root,'record-host')};
const targets=[];
const requests={'firefox-1':0,'firefox-2':0,'chrome-1':0,'chrome-2':0};
const server=createServer((req,res)=>{
  const browser=req.url?.split('?')[0].slice(1);
  if(!Object.hasOwn(requests,browser)) {res.writeHead(404).end();return;}
  requests[browser]++;
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
  res.end(`<!DOCTYPE html><title>Loading</title><main>Rendered ${browser} text</main>
    <script>
      let changes=0;
      function report(){ document.title='BX fixture ${browser} '+document.visibilityState+' '+changes++; }
      document.addEventListener('visibilitychange',report);
      report();
    </script>`);
});
function launch(name,exe,args) {
  const child=spawn(exe,args,{cwd:root,env,stdio:['ignore','ignore','pipe'],detached:true});
  const record={name,child,log:''}; targets.push(record);
  child.stderr.on('data',chunk=>{record.log=(record.log+chunk.toString()).slice(0,3500)});
  child.on('error',err=>{record.failure=err});
}
async function until(check,description) {
  const end=Date.now()+30000;
  do {
    for(const {name,child,failure} of targets) {
      if(failure) throw failure;
      if(child.exitCode!==null || child.signalCode) throw Error(`${name} stopped before ${description} (${child.exitCode}, ${child.signalCode})`);
    }
    if (await check()) return;
    await delay(150);
  } while(Date.now()<end);
  throw Error(`Timed out waiting for ${description}. Requests: ${JSON.stringify(requests)}; registrations: ${entries().length}`);
}
function entries(){return existsSync(records)?readdirSync(records).filter(n=>n.endsWith('.json')):[]}
async function bx(...args){
  const result=await run(dispatcher ?? join(dist,'bx-browser'),[...(dispatcher ? ['browser'] : []),...args,'--json'],{cwd:root,env,timeout:23000});
  return JSON.parse(result.stdout);
}
try {
  copyFileSync(native,hostCopy);
  writeFileSync(nativeManifest.path,'#!/bin/sh\nset -eu\nroot=${0%/*}\nprintf "%s\\n" "$$" >> "$root/hosts"\nexec "$root/mozeidon-native-app" "$@"\n',{mode:0o700});
  await assert.rejects(bx('profiles'),e=>e.code===1 && /no matching registration/.test(e.stderr));
  assert(!existsSync(records),'discovery created a registration store');
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`;
  const page=name=>`${base}/${name}?example=omit-this-query#omit-this-fragment`;
  const ffId='mozeidon-addon@egovelox.com';
  const ffProfile=dir('ff-profile');
  writeFileSync(join(dir('home','.mozilla','native-messaging-hosts'),'mozeidon.json'),JSON.stringify({...nativeManifest,allowed_extensions:[ffId]}));
  // Developer Edition only: disposable profile supporting the fork's existing
  // unsigned procInfo experiment. Do not change any real profile preferences.
  const prefs={'browser.shell.checkDefaultBrowser':false,'browser.startup.firstrunSkipsHomepage':true,'browser.startup.homepage_override.mstone':'ignore','browser.aboutwelcome.enabled':false,'browser.newtabpage.enabled':false,'extensions.autoDisableScopes':0,'extensions.enabledScopes':1,'extensions.experiments.enabled':true,'xpinstall.signatures.required':false,'extensions.update.enabled':false,'datareporting.policy.dataSubmissionEnabled':false,'network.captive-portal-service.enabled':false,'network.connectivity-service.enabled':false};
  writeFileSync(join(ffProfile,'user.js'),Object.entries(prefs).map(([k,v])=>`user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
  copyFileSync(join(dist,'firefox.xpi'),join(dir('ff-profile','extensions'),ffId+'.xpi'));
  const unpacked=dir('chrome-extension');
  execFileSync('unzip',['-q',join(dist,'chrome.zip'),'-d',unpacked],{cwd:root});
  const chromeID=createHash('sha256').update(unpacked).digest('hex').slice(0,32).replace(/./g,x=>String.fromCharCode(97+parseInt(x,16)));
  const chromeProfile=dir('config','google-chrome-for-testing');
  writeFileSync(join(dir('config','google-chrome-for-testing','NativeMessagingHosts'),'mozeidon.json'),JSON.stringify({...nativeManifest,allowed_origins:[`chrome-extension://${chromeID}/`]}));
  launch('firefox',firefox,['--headless','--no-remote','--profile',ffProfile,page('firefox-1'),page('firefox-2')]);
  // Headless Chrome accepts a single initial URL. A separate test-only
  // extension creates the second fixture tab; the reader has no test hooks.
  const opener=dir('opener');
  writeFileSync(join(opener,'manifest.json'),JSON.stringify({manifest_version:3,name:'Fixture opener',version:'1.0',background:{service_worker:'open.js'}}));
  writeFileSync(join(opener,'open.js'),`chrome.runtime.onInstalled.addListener(()=>chrome.tabs.create({active:false,url:${JSON.stringify(page('chrome-2'))}}))`);
  const extensions=[unpacked,opener].join(',');
  launch('chrome',chrome,['--headless',`--user-data-dir=${chromeProfile}`,`--disable-extensions-except=${extensions}`,`--load-extension=${extensions}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync',page('chrome-1')]);
  await until(()=>Object.values(requests).every(Boolean) && entries().length===2,'two isolated native registrations and all four pages');
  const profiles=await bx('profiles');
  assert.deepEqual(profiles.map(p=>p.browser).sort(),['chrome','firefox']);
  assert(profiles.every(p=>p.ready && p.version==='4.5'));
  let found;
  await until(async()=>{found=await bx('tab','find','BX fixture');return found.length===4},'all rendered titles');
  const background=found.filter(t=>t.title.includes(' hidden '));
  assert.deepEqual(background.map(t=>t.browser).sort(),['chrome','firefox']);
  for(const tab of background){
    const name=new URL(tab.url).pathname.slice(1);
    assert.equal(tab.url,`${base}/${name}`);
    assert(name.startsWith(`${tab.browser}-`));
    assert(!JSON.stringify(tab).includes('omit-this-'));
    const selected=await bx('tab','find',name,'--browser',tab.browser,'--profile',tab.profile);
    assert.deepEqual(selected,[tab]);
    const result=await bx('tab','read',tab.ref);
    assert.equal(result.text.trim(),`Rendered ${name} text`);
    assert.equal(result.ref,tab.ref);
    const stale=tab.ref.slice(0,-1)+(tab.ref.endsWith('a')?'b':'a');
    await assert.rejects(bx('tab','read',stale),e=>e.code===1 && !e.stdout && /changed/.test(e.stderr));
    console.log(`${tab.browser}: profiles, find, read, stale refusal passed`);
  }
  const byRef=(a,b)=>a.ref.localeCompare(b.ref);
  assert.deepEqual((await bx('tab','find','BX fixture')).sort(byRef),found.sort(byRef),'visibility or page identity changed');
  assert(Object.values(requests).every(count=>count===1),'fixture page reloaded');
  console.log('PASS: one request per fixture; neither background page activated');
} catch(error) {
  for (const {name,log} of targets) console.error(`${name} (fixture stderr): ${log}`);
  throw error;
} finally {
  server.close();
  server.closeAllConnections();
  for(const {child} of targets) {
    if(child.pid && child.exitCode===null && child.signalCode===null) {
      const closed=once(child,'exit');
      child.kill('SIGTERM');
      const timer=setTimeout(()=>child.kill('SIGKILL'),5000);
      await closed;clearTimeout(timer);
    }
    // Chromium helpers can retain an inherited stderr fd after the main
    // browser process exits. The parent must not wait for that fd's EOF.
    child.stderr.destroy();
  }
  if(existsSync(ledger)) {
    const pids=readFileSync(ledger,'utf8').trim().split('\n');
    assert(pids.every(v=>/^[1-9][0-9]*$/.test(v)),'invalid native host test ledger');
    execFileSync('python3',['-I',join(import.meta.dirname,'stop-fixture-hosts.py'),hostCopy,...pids],{stdio:'inherit'});
    console.log(`Verified shutdown of ${pids.length} fixture native hosts.`);
  }
  rmSync(root,{recursive:true});
  console.log('Closed fixture browsers and removed test profiles.');
}
