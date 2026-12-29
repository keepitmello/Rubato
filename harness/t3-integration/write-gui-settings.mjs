#!/usr/bin/env node
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  agyHome as resolveAgyHome,
  findAgy,
  installLeadAgent,
  installLeadMcp,
  installLeadSkills,
  LEAD_INSTANCE_ID,
  seedLeadInstance,
} from './agy-lead.mjs';
import { catalogSlugs } from './src/model-catalog-order.mjs';

const home = process.env.RUBATO_GUI_T3_HOME;
const bridge = process.env.RUBATO_GUI_BRIDGE;
const descriptor = process.env.RUBATO_GUI_DESCRIPTOR;
const catalogue = process.env.RUBATO_GUI_CATALOGUE;
if (!home || !bridge || !descriptor || !catalogue) {
  throw new Error('RUBATO_GUI_T3_HOME, BRIDGE, DESCRIPTOR, CATALOGUE are required');
}
if (![bridge, descriptor, catalogue, home].every((value) => path.isAbsolute(value))) {
  throw new Error('GUI settings paths must be absolute');
}

const userdata = path.join(home, 'userdata');
await mkdir(userdata, { recursive: true, mode: 0o700 });

// 이 파일이 지키는 선. 앱 설정에는 성질이 다른 두 가지가 섞여 있다.
//
//   배선  — 앱이 Rubato 에 닿기 위해 반드시 맞아야 하는 것. 드라이버, 브리지
//          모듈 경로, descriptor 경로. 레포를 옮기면 절대경로가 달라지므로
//          이건 우리 것이고, 매번 다시 쓴다.
//   취향  — 기본 모델, 모델 순서, 어떤 프로바이더를 켜둘지, 글꼴. 처음 깔 때
//          쓸 만한 값을 넣어 주는 것까지가 우리 몫이고, 그 뒤로는 사용자 것이다.
//
// 예전에는 이 둘을 가르지 않고 매번 전부 덮어썼다. 그래서 `rubato restart` 나
// `rubato update` 를 할 때마다 사용자가 고른 기본 모델이 xai/grok-4.7 로
// 되돌아갔고, 고른 reasoningEffort 도 같이 사라졌다. 업데이트가 설정을 되돌리면
// 사람은 그 설정 화면을 믿지 않게 된다.
//
// 그래서 취향 값은 **없을 때만** 채운다. 있으면 그대로 둔다. "없음" 에 의미를
// 싣는 자리(키가 빠지면 스키마 기본값이 켜지는 것들)는 아래에 따로 적어 둔다.
const seedIfMissing = (object, key, value) => {
  if (object[key] === undefined || object[key] === null) object[key] = value;
};

const settingsPath = path.join(userdata, 'settings.json');
let settings = {};
try { settings = JSON.parse(await readFile(settingsPath, 'utf8')); } catch { /* first install */ }
if (!settings || typeof settings !== 'object') settings = {};
// 구형 T3의 연결 설정이다. 현재 핀은 관리 정책의 limits.linkedEnvironments를 따른다.
if (process.env.RUBATO_GUI_SERVER_ONLY === '1' && !Object.hasOwn(settings, 'linkedEnvironmentsEnabled')) {
  settings.linkedEnvironmentsEnabled = true;
}
const instances = settings.providerInstances && typeof settings.providerInstances === 'object'
  ? settings.providerInstances : {};
// 우리가 예전에 만들어 둔 인스턴스는 끈다 — 같은 드라이버가 둘 뜨면 목록이
// 겹친다. 사용자가 손수 만든 다른 프로바이더는 건드리지 않는다: 그 목록에
// 무엇을 둘지는 사용자가 정할 일이지 설치기가 정할 일이 아니다.
for (const [id, instance] of Object.entries(instances)) {
  if (id === 'rubato') continue;
  if (instance && typeof instance === 'object' && instance.driver === 'rubato-pi') instance.enabled = false;
}
// 배선. 매번 쓴다.
instances.rubato = {
  ...(instances.rubato && typeof instances.rubato === 'object' ? instances.rubato : {}),
  driver: 'rubato-pi',
  displayName: 'Rubato',
  environment: [],
  enabled: true,
  config: { bridgeModule: bridge, descriptorPath: descriptor, catalogueCwd: catalogue },
};
// 공식 agy 가 있으면 Rubato 리드를 agy 에이전트와 "루바토 리드" 인스턴스로 건넨다
// (agy-lead.mjs). 에이전트는 이 T3 홈 주인의 HOME 에 둔다. T3 홈이 HOME 밖이면 테스트나
// 따로 띄운 홈이라 그 HOME 의 ~/.gemini 를 건드리지 않는다. Windows 는 USERPROFILE 이 그 HOME 이다. 인스턴스는 한 번만 넣고
// 표식을 남긴다 — 사용자가 지운 것을 업데이트마다 되살리지 않는다.
const agyHome = resolveAgyHome(process.env);
const agyOfferedPath = path.join(userdata, '.rubato-agy-lead');
const agyRel = agyHome && path.isAbsolute(agyHome) ? path.relative(agyHome, home) : null;
const homeOwned = agyRel !== null && agyRel !== '..' && !agyRel.startsWith(`..${path.sep}`) && !path.isAbsolute(agyRel);
let agyOffered = false;
if (homeOwned) {
  const agy = await findAgy(process.env);
  if (agy) {
    // Discovery belongs to this installation, even after the last account was removed.
    instances.rubato.config.agyBinaryPath = agy;
    try { await installLeadAgent(agyHome); } catch (error) { console.warn(`agy 리드 에이전트를 쓰지 못했다: ${error.message}`); }
    try { await installLeadSkills(agyHome); } catch (error) { console.warn(`agy 스킬 링크를 쓰지 못했다: ${error.message}`); }
    try { await installLeadMcp(agyHome); } catch (error) { console.warn(`agy MCP 설정을 쓰지 못했다: ${error.message}`); }
    const offered = await access(agyOfferedPath).then(() => true, () => false);
    if (!offered) {
      seedLeadInstance(instances, agy);
      agyOffered = true;
    }
  }
}
// The official CLI does not forward MCP confirmations on its headless ACP path.
// Local AGY threads reuse the app's existing ACP form handler through this adapter.
const approvalBridge = path.resolve(import.meta.dirname, 'agy-acp-approval.mjs');
for (const instance of Object.values(instances)) {
  if (instance?.driver !== 'antigravity' || instance.enabled === false ||
      !instance.environment?.some?.(entry => entry.name === 'RUBATO_LOCAL_AGY_AGENT')) continue;
  instance.environment = [...instance.environment.filter(entry => entry.name !== 'RUBATO_LOCAL_AGY_APPROVAL_BRIDGE'),
    { name: 'RUBATO_LOCAL_AGY_APPROVAL_BRIDGE', value: approvalBridge, sensitive: false }];
}
const { rubato: rubatoInstance, ...otherInstances } = instances;
settings.providerInstances = { rubato: rubatoInstance, ...otherInstances };
const prefs = settings.providerModelPreferences && typeof settings.providerModelPreferences === 'object'
  ? settings.providerModelPreferences : {};
const rubatoPrefs = prefs.rubato && typeof prefs.rubato === 'object' ? prefs.rubato : {};
// 숨긴 모델은 취향이라 지킨다. 목록 순서는 배선이라 매번 카탈로그 순서로 쓴다.
// 앱에는 Rubato 모델 순서를 바꾸는 화면이 없다 — 설정 화면이 순서 편집이 있는
// upstream 패널 대신 RubatoProvidersSettings 로 갈아 끼워져 있다. 그래서 저장된
// 순서는 언제나 예전 설치가 넣은 카탈로그 사본이었고, 그걸 "사용자 순서"로 지키며
// 새 모델을 끝에 붙이자 세대 교체(Fable 5.1 → 5.2, Haiku 4.5 → 5.5)마다 새 모델이
// 목록 맨 아래로 밀렸다 (2026-11-10).
prefs.rubato = {
  hiddenModels: Array.isArray(rubatoPrefs.hiddenModels) ? rubatoPrefs.hiddenModels : [],
  modelOrder: catalogSlugs(),
};
settings.providerModelPreferences = prefs;

// providers 는 구형 드라이버 맵이고, 키가 없으면 스키마 기본값으로 디코드된다.
// 그 기본값이 codex 와 claudeAgent 를 켜진 상태로 만들어서, 아무것도 안 쓰면
// 화면에 Codex 와 Claude 가 같이 뜬다. 그래서 여섯 개의 키가 **있기는** 해야 한다.
// 다만 이미 적혀 있는 값은 사용자가 정한 것이다 — Codex 를 일부러 켠 사람에게
// 업데이트가 그것을 도로 끄지 않는다. 없는 키만 꺼진 상태로 채운다.
const builtInDrivers = ['codex', 'claudeAgent', 'cursor', 'grok', 'opencode', 'antigravity'];
const providers = settings.providers && typeof settings.providers === 'object' ? settings.providers : {};
for (const kind of builtInDrivers) {
  if (providers[kind] && typeof providers[kind] === 'object') {
    seedIfMissing(providers[kind], 'enabled', false);
  } else {
    providers[kind] = { enabled: false };
  }
}
settings.providers = providers;

// 셋 다 따로 디코드되고, textGenerationModelSelection 은 기본값이 codex 라서
// 비워두면 껐던 드라이버가 그 자리로 되돌아온다. 그래서 키는 있어야 하지만,
// **값은 사용자 것이다.** 적혀 있으면 그대로 두고, 없을 때만 채운다.
//
// 뒤의 둘은 제목 짓기와 커밋 메시지 쓰기다. 기본 모델을 따라가게 하고 싶어지지만
// 그러면 Opus 를 골라둔 사람이 제목 한 줄마다 Opus 값을 낸다. 잔일에는 싼 모델을
// 둔다 — 사람이 그 자리를 직접 바꾼 적이 있으면 물론 그것을 지킨다.
async function pickSeedDefaultModel() {
  const slugs = catalogSlugs();
  const homeDir = process.env.HOME || process.env.USERPROFILE || homedir();
  const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(homeDir, '.rubato-pi', 'agent');
  try {
    const auth = JSON.parse(await readFile(path.join(agentDir, 'auth.json'), 'utf8'));
    const connected = new Set(
      Object.entries(auth || {})
        .filter(([, cred]) => cred && typeof cred === 'object' && (cred.access || cred.key || cred.token || cred.refresh))
        .map(([provider]) => provider),
    );
    if (connected.size > 0) {
      const matched = slugs.find((slug) => connected.has(slug.split('/')[0]));
      if (matched) return matched;
    }
  } catch { /* no auth.json yet */ }
  return slugs[0] ?? 'xai/grok-4.7';
}
const modest = { instanceId: 'rubato', model: await pickSeedDefaultModel() };
seedIfMissing(settings, 'defaultModelSelection', modest);
seedIfMissing(settings, 'textGenerationModelSelection', modest);
seedIfMissing(settings, 'sourceControlWriterModelSelection', modest);
// 재시작은 이 스크립트를 앱이 켜진 채로 부른다(install-gui.sh --prepare). 켜진 서버는
// 이 파일을 지켜보다 다시 읽으므로, 바뀐 것이 없으면 쓰지 않는다.
const nextSettings = `${JSON.stringify(settings, null, 2)}\n`;
let currentSettings = null;
try { currentSettings = await readFile(settingsPath, 'utf8'); } catch { /* first install */ }
if (currentSettings !== nextSettings) await writeFile(settingsPath, nextSettings);
if (agyOffered) await writeFile(agyOfferedPath, `${JSON.stringify({ instance: LEAD_INSTANCE_ID })}\n`);

const clientPath = path.join(userdata, 'client-settings.json');
let client = {};
try { client = JSON.parse(await readFile(clientPath, 'utf8')); } catch { /* first install */ }
if (!client || typeof client !== 'object') client = {};

// T3 가 "legacy"·"beta" 로 분류해 기본으로 끄거나, 기본값이 언제든 바뀔 수
// 있는 자리에 두는 값들. Rubato 쪽 기능이 거기 걸려 있어서 우리가 정해 준다.
//
// 매번 덮어쓰지는 않는다. 사용자가 끈 것을 업데이트마다 도로 켜는 건
// 설정이 아니라 강요고, 그러면 사용자는 이 파일을 신뢰하지 않게 된다.
// 그래서 판마다 그 판에서 바뀐 값만 적고, 적용한 판 번호를 남긴다. 새 판은
// 한 번만 들어가고, 그 뒤 사용자가 바꾼 값은 그대로 둔다. 처음 까는 기계는
// 모든 판을 순서대로 받는다.
const RECOMMENDED_REVISIONS = [
  {
    revision: 1,
    values: {
      // 컨텍스트 사용량 미터. 브릿지가 thread.token-usage.updated 를 보내는데
      // 이 값이 꺼져 있으면 컴포저가 미터를 아예 안 그린다.
      contextWindowMeterEnabled: true,
      // 슬래시 메뉴의 스킬. 드라이버가 채우는 스킬 목록이 여기로 나온다.
      // 기본값이 true 지만 업스트림이 뒤집으면 우리 기능이 조용히 사라진다.
      showSkillsInSlashMenu: true,
    },
  },
  {
    revision: 2,
    values: {
      // 새 사이드바. 프로젝트 레일과 홈 화면 프로젝트 줄이 그 위에 선다
      // (project-rail-edits.mjs). 레거시 트리는 설정에서 다시 켤 수 있다.
      legacySidebarEnabled: false,
      // 에이전트가 도는 스레드를 Working 칸에 접는 T3 베타. 목록은 사용자에게
      // 돌아온 순서로 선다.
      sidebarWorkingShelfEnabled: true,
    },
  },
];
const stampPath = path.join(userdata, '.rubato-gui-settings');
let applied = 0;
try { applied = Number(JSON.parse(await readFile(stampPath, 'utf8')).revision) || 0; } catch { /* 처음 */ }
const pending = RECOMMENDED_REVISIONS.filter(({ revision }) => revision > applied);
if (pending.length > 0) {
  for (const { values } of pending) Object.assign(client, values);
  await writeFile(stampPath, `${JSON.stringify({ revision: pending.at(-1).revision })}\n`);
  await writeFile(clientPath, `${JSON.stringify(client)}\n`);
}
// 바꿀 것이 없으면 쓰지 않는다. 글꼴·테마처럼 우리가 손대지 않는 값까지 이 파일
// 안에 있는데, 안 바뀐 파일을 다시 쓰는 것은 얻는 것 없이 잃을 것만 있는 일이다.
