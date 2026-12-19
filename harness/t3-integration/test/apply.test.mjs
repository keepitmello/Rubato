import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {applyIntegration,installedIntact,integrationEdits,integrationOverlays} from '../apply.mjs';

test('the mobile build can load the committed overlay outside the checkout', async(t)=>{
  const work=await mkdtemp(path.join(tmpdir(),'rubato mobile-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  const stage=fileURLToPath(new URL('../packaging/committed-integration.mjs',import.meta.url));
  const dir=execFileSync(process.execPath,[stage,work],{encoding:'utf8',cwd:work});
  assert.ok(path.relative(work,dir).startsWith(`source${path.sep}`));
  const staged=await import(pathToFileURL(path.join(dir,'apply.mjs')).href);
  assert.equal(typeof staged.applyIntegration,'function');
});

test('every edited upstream file is registered for installation verification', async()=>{
  const pin=JSON.parse(await readFile(new URL('../upstream.json',import.meta.url),'utf8'));
  assert.deepEqual(Object.keys(integrationEdits).filter((relative)=>!(relative in pin.targets)),[]);
  assert.deepEqual(Object.keys(pin.targets).filter((relative)=>!(relative in integrationEdits)&&!integrationOverlays.includes(relative)),[]);
});

test('overlay is guarded, idempotent, reversible and rejects dirty upstream before writes', {skip:!process.env.T3_SOURCE}, async(t)=>{
  const source=process.env.T3_SOURCE;
  const manifest=JSON.parse(await readFile(path.join(source,'.rubato-pi-overlay.json'),'utf8'));
  const root=await mkdtemp(path.join(tmpdir(),'rb-overlay-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(const [relative,entry] of Object.entries(manifest.files)) {
    await mkdir(path.dirname(path.join(root,relative)),{recursive:true});
    if(entry.original!==null) await writeFile(path.join(root,relative),entry.original);
  }
  // A new target may not be in the previous installation's manifest yet.
  const pin=JSON.parse(await readFile(new URL('../upstream.json',import.meta.url),'utf8'));
  for(const relative of Object.keys(pin.targets)) {
    if(manifest.files[relative]) continue;
    await mkdir(path.dirname(path.join(root,relative)),{recursive:true});
    await writeFile(path.join(root,relative),execFileSync('git',['-C',source,'show',`${pin.upstreamCommit}:${relative}`],{maxBuffer:1<<28}));
  }
  // 새 overlay 파일도 포함한 이번 설치의 매니페스트와 비교한다.
  await mkdir(path.join(root,'apps/desktop/src/updates'),{recursive:true});
  await mkdir(path.join(root,'apps/web/src/components/desktop'),{recursive:true});
  const first=await applyIntegration({t3:root});
  const catalog = 'apps/mobile/targets/notification-service/Assets.xcassets';
  for (const name of ['roo-notification', 'segno-notification']) {
    const asset = `${catalog}/${name}.imageset/${name}.png`;
    const original = await readFile(new URL(`../overlay/${asset}`, import.meta.url));
    assert.deepEqual(await readFile(path.join(root, asset)), original);
  }
  const desktopApp = await readFile(path.join(root, 'apps/desktop/src/app/DesktopApp.ts'), 'utf8');
  assert.doesNotMatch(desktopApp, /if \(settings\.wslOnly === true && settings\.wslBackendEnabled === true\)/);
  assert.ok(desktopApp.indexOf('yield* desktopWindow.showConnectingSplash;') < desktopApp.indexOf('yield* primaryBackend.start;'));
  assert.match(await readFile(path.join(root, 'apps/desktop/src/window/DesktopWindow.ts'), 'utf8'), /Rubato를 여는 중/);
  const settings = 'apps/web/src/components/settings';
  const panels = await readFile(path.join(root, settings, 'SettingsPanels.tsx'), 'utf8');
  const general = panels.split('export function GeneralSettingsPanel()')[1].split('\nexport function ')[0];
  assert.match(general, /<SettingsPageContainer>\s*(?:\{\/\*.*\*\/\}\s*)?<SettingsSection id="rubato-about"[^>]*>\s*<RubatoAboutSection \/>/);
  assert.equal(panels.split('<RubatoAboutSection />').length, 2, 'show only one Rubato information card');
  const settingsNav = await readFile(path.join(root, settings, 'SettingsSidebarNav.tsx'), 'utf8');
  assert.match(settingsNav, /to === "\/settings\/about" \? <RubatoUpdateDot \/>/);
  const mobileSettings = 'apps/mobile/src/features/settings';
  const detail = await readFile(path.join(root, mobileSettings, 'SettingsEnvironmentDetailRouteScreen.tsx'), 'utf8');
  assert.match(detail, /<MacRestartSection\s+environmentId=\{environmentId\}\s+label=\{environment\.environmentLabel\}/);
  const about = path.join(mobileSettings, 'SettingsAboutRouteScreen.tsx');
  const aboutText = await readFile(path.join(root, about), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return execFileSync('git',['-C',source,'show',`${pin.upstreamCommit}:${about}`],{encoding:'utf8'});
  });
  assert.doesNotMatch(aboutText, /MacRestartSection/);
  const installed=JSON.parse(await readFile(path.join(root,'.rubato-pi-overlay.json'),'utf8'));
  assert.equal(first.changes.length,Object.keys(installed.files).length);
  // Account roles belong in settings, not in the conversation composer.
  for (const relative of [
    'apps/web/src/components/chat/ChatComposer.tsx',
    'apps/web/src/components/ChatView.tsx',
  ]) {
    assert.doesNotMatch(await readFile(path.join(root,relative),'utf8'), /RubatoSessionAccountBadge|rubatoAccount\b/);
  }
  await assert.rejects(readFile(path.join(root,'apps/web/src/components/chat/RubatoSessionAccountBadge.tsx')), {code:'ENOENT'});
  assert.equal((await applyIntegration({t3:root})).changes.length,0);
  // Upgrading the previous overlay removes its composer account badge too.
  const oldBadge='apps/web/src/components/chat/RubatoSessionAccountBadge.tsx';
  const oldBadgeText='// previous account badge\n';
  installed.files[oldBadge]={original:null,installedHash:createHash('sha256').update(oldBadgeText).digest('hex')};
  await writeFile(path.join(root,oldBadge),oldBadgeText);
  await writeFile(path.join(root,'.rubato-pi-overlay.json'),JSON.stringify(installed));
  assert.deepEqual((await applyIntegration({t3:root})).changes,[oldBadge]);
  await assert.rejects(readFile(path.join(root,oldBadge)), {code:'ENOENT'});
  assert.equal((await applyIntegration({t3:root})).changes.length,0);
  // An intact old replacement must upgrade even when the new transform can no
  // longer reverse it. The manifest hash distinguishes it from a user's edit.
  const priorTarget='apps/web/src/components/chat/MessagesTimeline.logic.ts';
  const priorText=manifest.files[priorTarget].original+'\n// previous Rubato overlay\n';
  const priorManifest=JSON.parse(await readFile(path.join(root,'.rubato-pi-overlay.json'),'utf8'));
  priorManifest.files[priorTarget].installedHash=createHash('sha256').update(priorText).digest('hex');
  await writeFile(path.join(root,priorTarget),priorText);
  await writeFile(path.join(root,'.rubato-pi-overlay.json'),JSON.stringify(priorManifest));
  assert.deepEqual((await applyIntegration({t3:root})).changes,[priorTarget]);
  assert.equal((await applyIntegration({t3:root})).changes.length,0);
  // A target that left the list is reverted from the manifest. After the pin
  // checkout it is already original; that is not a local change. An edited one is.
  const dropped='apps/web/src/components/ThreadDropped.tsx';
  const droppedManifest=JSON.parse(await readFile(path.join(root,'.rubato-pi-overlay.json'),'utf8'));
  droppedManifest.files[dropped]={original:'upstream\n',installedHash:createHash('sha256').update('rubato\n').digest('hex')};
  await writeFile(path.join(root,'.rubato-pi-overlay.json'),JSON.stringify(droppedManifest));
  await writeFile(path.join(root,dropped),'user edit\n');
  await assert.rejects(applyIntegration({t3:root}),/local changes: .*ThreadDropped/);
  await writeFile(path.join(root,dropped),'upstream\n');
  await applyIntegration({t3:root});
  assert.equal(await readFile(path.join(root,dropped),'utf8'),'upstream\n');
  assert.equal(JSON.parse(await readFile(path.join(root,'.rubato-pi-overlay.json'),'utf8')).files[dropped],undefined);
  const target=path.join(root,'apps/server/src/serverRuntimeStartup.ts');
  const good=await readFile(target,'utf8');
  await writeFile(target,good+'\n// user edit\n');
  await assert.rejects(applyIntegration({t3:root}),/changed outside/);
  await assert.rejects(applyIntegration({t3:root,remove:true}),/changed outside/);
  assert.equal(await readFile(target,'utf8'),good+'\n// user edit\n');
  await writeFile(target,good);
  await applyIntegration({t3:root,remove:true});
  assert.equal(await readFile(target,'utf8'),manifest.files['apps/server/src/serverRuntimeStartup.ts'].original);
  await assert.rejects(readFile(path.join(root,'apps/server/src/provider/Drivers/RubatoPiDriver.ts')), {code:'ENOENT'});
});

test('a target that left the list across a pin bump is the new pin original, not a local change', {skip:!process.env.T3_SOURCE}, async(t)=>{
  const source=process.env.T3_SOURCE;
  const pin=JSON.parse(await readFile(new URL('../upstream.json',import.meta.url),'utf8'));
  const root=await mkdtemp(path.join(tmpdir(),'rb-overlay-pin-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'});
  for(const relative of Object.keys(pin.targets)) {
    await mkdir(path.dirname(path.join(root,relative)),{recursive:true});
    await writeFile(path.join(root,relative),execFileSync('git',['-C',source,'show',`${pin.upstreamCommit}:${relative}`],{maxBuffer:1<<28}));
  }
  // Overlay files land in directories the pin may not have yet.
  const overlay=fileURLToPath(new URL('../overlay/',import.meta.url));
  for(const relative of execFileSync('find',['.','-type','f'],{cwd:overlay,encoding:'utf8'}).split('\n').filter(Boolean))
    await mkdir(path.dirname(path.join(root,relative)),{recursive:true});
  // install-gui.sh checks the new pin out before applying: the dropped file is
  // that pin's original, while the manifest still holds the previous pin's.
  const dropped='apps/web/src/routes/DroppedAcrossPins.tsx';
  await mkdir(path.dirname(path.join(root,dropped)),{recursive:true});
  await writeFile(path.join(root,dropped),'new pin original\n');
  git('init','-q'); git('add','-A'); git('-c','user.email=t@t','-c','user.name=t','commit','-qm','pin');
  await writeFile(path.join(root,'.rubato-pi-overlay.json'),JSON.stringify({version:1,files:{[dropped]:{
    original:'previous pin original\n',installedHash:createHash('sha256').update('rubato\n').digest('hex')}}}));
  await applyIntegration({t3:root});
  assert.equal(await readFile(path.join(root,dropped),'utf8'),'new pin original\n');
  assert.equal(JSON.parse(await readFile(path.join(root,'.rubato-pi-overlay.json'),'utf8')).files[dropped],undefined);
  // A human edit on top of the new pin is still refused.
  const manifest=JSON.parse(await readFile(path.join(root,'.rubato-pi-overlay.json'),'utf8'));
  manifest.files[dropped]={original:'previous pin original\n',installedHash:createHash('sha256').update('rubato\n').digest('hex')};
  await writeFile(path.join(root,'.rubato-pi-overlay.json'),JSON.stringify(manifest));
  await writeFile(path.join(root,dropped),'user edit\n');
  await assert.rejects(applyIntegration({t3:root}),/local changes: .*DroppedAcrossPins/);
});

// The V1 → V2 update on a real machine (2026-10-17): a V1 overlay file renamed only in case
// (rubatoStepRewind.ts → RubatoStepRewind.ts) and V1 edit targets whose folders V2 dropped
// stopped the install, each refused or written into a missing folder.
test('an update finds a file renamed only in case, and leaves paths the new pin dropped absent', {skip:!process.env.T3_SOURCE}, async(t)=>{
  const source=process.env.T3_SOURCE;
  const pin=JSON.parse(await readFile(new URL('../upstream.json',import.meta.url),'utf8'));
  const root=await mkdtemp(path.join(tmpdir(),'rb-overlay-v1-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'});
  for(const relative of Object.keys(pin.targets)) {
    await mkdir(path.dirname(path.join(root,relative)),{recursive:true});
    await writeFile(path.join(root,relative),execFileSync('git',['-C',source,'show',`${pin.upstreamCommit}:${relative}`],{maxBuffer:1<<28}));
  }
  const overlay=fileURLToPath(new URL('../overlay/',import.meta.url));
  for(const relative of execFileSync('find',['.','-type','f'],{cwd:overlay,encoding:'utf8'}).split('\n').filter(Boolean))
    await mkdir(path.dirname(path.join(root,relative)),{recursive:true});
  git('init','-q'); git('add','-A'); git('-c','user.email=t@t','-c','user.name=t','commit','-qm','pin');
  const sha=(text)=>createHash('sha256').update(text).digest('hex');
  // What the V1 install left: its overlay file under the old name, and a record of an edit to a
  // file in a folder the new pin no longer has.
  const oldName='apps/server/src/rubatoStepRewind.ts';
  await writeFile(path.join(root,oldName),'v1 overlay\n');
  const dropped='apps/server/src/provider/Layers/DroppedInV2.ts';
  await writeFile(path.join(root,'.rubato-pi-overlay.json'),JSON.stringify({version:1,files:{
    [oldName]:{original:null,installedHash:sha('v1 overlay\n')},
    [dropped]:{original:'v1 original\n',installedHash:sha('v1 edited\n')},
  }}));
  await applyIntegration({t3:root});
  const fresh=await readFile(new URL('../overlay/apps/server/src/RubatoStepRewind.ts',import.meta.url),'utf8');
  assert.equal(await readFile(path.join(root,'apps/server/src/RubatoStepRewind.ts'),'utf8'),fresh);
  // A case-sensitive disk keeps two files: the old one goes like any dropped overlay file.
  const names=execFileSync('ls',[path.join(root,'apps/server/src')],{encoding:'utf8'}).split('\n');
  assert.equal(names.filter((name)=>name.toLowerCase()==='rubatosteprewind.ts').length,1);
  await assert.rejects(readFile(path.join(root,dropped),'utf8'),/ENOENT/);
  assert.deepEqual((await applyIntegration({t3:root,check:true})).changes,[]);
});

// The launcher that names the app is read from the tree at every start. A tree
// left between the pin checkout and the overlay has T3's own launcher, which
// made and opened "T3 Code (Alpha).app". start-gui.sh asks this before using it.
test('verify tells an installed tree from one the install left half-done', async(t)=>{
  const root=await mkdtemp(path.join(tmpdir(),'rb-overlay-verify-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const sha=(text)=>createHash('sha256').update(text).digest('hex');
  const launcher='apps/desktop/scripts/electron-launcher.mjs';
  const added='apps/web/src/components/RubatoIcon.tsx';
  const removed='apps/web/src/components/Removed.tsx';
  await mkdir(path.join(root,'apps/desktop/scripts'),{recursive:true});
  await mkdir(path.join(root,'apps/web/src/components'),{recursive:true});
  assert.deepEqual(await installedIntact({t3:root}),{intact:false,drifted:['.rubato-pi-overlay.json']});
  const rubato='const APP_DISPLAY_NAME = "Rubato";\n';
  const upstream='const APP_DISPLAY_NAME = "T3 Code (Alpha)";\n';
  await writeFile(path.join(root,launcher),rubato);
  await writeFile(path.join(root,added),'icon\n');
  await writeFile(path.join(root,'.rubato-pi-overlay.json'),JSON.stringify({version:1,files:{
    [launcher]:{original:upstream,installedHash:sha(rubato)},
    [added]:{original:null,installedHash:sha('icon\n')},
    [removed]:{original:'old\n',installedHash:null},
  }}));
  assert.deepEqual(await installedIntact({t3:root}),{intact:true,drifted:[]});
  // install-gui.sh: checkout --force <pin> succeeded, apply.mjs then failed.
  await writeFile(path.join(root,launcher),upstream);
  assert.deepEqual(await installedIntact({t3:root}),{intact:false,drifted:[launcher]});
  await writeFile(path.join(root,launcher),rubato);
  await writeFile(path.join(root,removed),'old\n');
  await rm(path.join(root,added));
  assert.deepEqual((await installedIntact({t3:root})).drifted.sort(),[added,removed].sort());
  // The CLI answers with its exit code; start-gui.sh only reads that.
  const cli=fileURLToPath(new URL('../apply.mjs',import.meta.url));
  await rm(path.join(root,removed));
  await writeFile(path.join(root,added),'icon\n');
  assert.doesNotThrow(()=>execFileSync(process.execPath,[cli,'--t3',root,'--verify'],{stdio:'pipe'}));
  await writeFile(path.join(root,launcher),upstream);
  assert.throws(()=>execFileSync(process.execPath,[cli,'--t3',root,'--verify'],{stdio:'pipe'}),(error)=>error.status===1);
});

test('Rubato desktop identity separates userData, AUMID, and Linux desktop entry from T3 Code so both can run together', () => {
  const userDataEdits = integrationEdits['apps/desktop/src/app/DesktopUserData.ts'];
  assert.ok(Array.isArray(userDataEdits) && userDataEdits.length >= 1);
  const userDataReplacement = userDataEdits.map(([, replacement]) => replacement).join('\n');
  assert.match(userDataReplacement, /"rubato-desktop"/);
  assert.match(userDataReplacement, /"rubato-desktop-dev"/);
  assert.equal(userDataReplacement.includes('current: "t3code-v2"'), false);

  // The first start on rubato-desktop imports only the browser storage Rubato itself used until
  // then (t3code-v2), never a T3 Code profile: the October t3code copy brought back drafts of
  // long-started threads and blocked new threads.
  const importEdits = integrationEdits['apps/desktop/src/app/DesktopLegacyLocalStorage.ts'];
  const upstreamImport = [
    'const V1_PROFILE_NAMES = ["T3 Code (Alpha)", "t3code"];',
    '    if (Option.isNone(read)) return;',
    '    yield* Effect.logInfo("V1 Local Storage ready to import", {',
  ].join('\n');
  let applied = upstreamImport;
  for (const [from, to] of importEdits) {
    assert.ok(applied.includes(from));
    applied = applied.replace(from, to);
  }
  assert.match(applied, /const V1_PROFILE_NAMES = \["t3code-v2"\];/);
  assert.equal(applied.includes('"t3code"'), false);
  assert.equal(applied.includes('"T3 Code (Alpha)"'), false);
  assert.match(applied, /key\.startsWith\("rubato"\)/);

  const envEdits = integrationEdits['apps/desktop/src/app/DesktopEnvironment.ts'];
  const envReplacement = envEdits.map(([, replacement]) => replacement).join('\n');
  assert.match(envReplacement, /"app\.rubato\.t3"/);
  assert.match(envReplacement, /"app\.rubato\.t3\.dev"/);

  const earlyEdits = integrationEdits['apps/desktop/src/app/DesktopEarlyElectronStartup.ts'];
  const earlyReplacement = earlyEdits.map(([, replacement]) => replacement).join('\n');
  assert.match(earlyReplacement, /"app\.rubato\.t3\.desktop"/);
});
