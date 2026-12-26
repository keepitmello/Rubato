import path from 'node:path';
import { PUSH_KINDS, normalizePreferences } from '../../push-relay/mac/grants.mjs';
import { EXTERNAL_COMPANION_PRESETS } from '../../companion/registry.mjs';
import { updateVoiceConfig, voiceSettingsStatus, voiceLiveProvider } from '../../t3-integration/src/voice/settings.mjs';
import { companions } from './connections-companions.mjs';
import { privateOutput } from './connections-files.mjs';
import { loadQrEncoder } from './connections-qr.mjs';

const post = (ctx, route, body = {}) => ctx.request(`/rubato/${route}`, { method: 'POST', body });
const pick = (obj, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(obj, key)).map(key => [key, obj[key]]));

const external = {
  description: 'External MCP companions. Show with id for Tailscale setup URLs and instructions. Keep credential files private.',
  operations: {
    create: 'Register title and preset. Saves the two one-time credentials in a new private JSON file.',
    rotate: 'Replace both credentials for id, invalidating the old pair. Saves a new private JSON file.',
    update: 'Set title and/or enabled for id.',
    follow: 'Set id, leadId, watching:boolean.',
    delete: 'Remove id, revoking access.',
  },
  async show(ctx, { id } = {}) {
    const { companions } = await ctx.request('/rubato/external-companions');
    const values = companions.map(row => pick(row,
      ['id', 'title', 'preset', 'enabled', 'createdAt', 'lastSignalAt', 'lastMcpAt', 'followedLeads']));
    const result = { values, choices: { preset: EXTERNAL_COMPANION_PRESETS, id: values.map(c => c.id) } };
    if (id !== undefined) {
      if (!result.choices.id.includes(id)) throw new Error('Unknown external companion.');
      result.setup = pick(await ctx.request(`/rubato/external-companions/${encodeURIComponent(id)}/setup`),
        ['ready', 'reason', 'mcpUrl', 'signalUrl', 'prompt']);
    }
    return result;
  },
  async change(ctx, operation, input = {}) {
    if (!Object.hasOwn(external.operations, operation)) throw new Error('Unknown external companion operation.');
    const issue = operation === 'create' || operation === 'rotate';
    const save = issue ? await privateOutput(ctx) : null;
    const { id, tokens } = await post(ctx, 'external-companions', {
      action: operation, ...pick(input, ['id', 'title', 'preset', 'enabled', 'leadId', 'watching']),
    });
    if (!issue) return { id };
    if (!tokens?.signalToken || !tokens?.mcpToken || tokens.signalToken === tokens.mcpToken)
      throw new Error('Missing issued credentials; use rotate to retry.');
    return { id, credentialsFile: await save('credentials.json', JSON.stringify({ id,
      mcpToken: tokens.mcpToken, signalToken: tokens.signalToken }, null, 2)) };
  },
};

function voicePath(ctx) {
  return ctx.env.RUBATO_VOICE_CONFIG ?? path.join(ctx.home, 'voice.json');
}

const voice = {
  description: 'Dictation, transcription and shortcut access. For call voices and Fish Audio use companions.',
  operations: {
    save: 'Set model, liveProvider, languages, openaiApiKey and/or elevenlabsApiKey via $file/$env. Null clears a saved key.',
    'rotate-token': 'Revoke the previous shortcut token and generate a new one in voice.json.',
  },
  async show(ctx) {
    const status = voiceSettingsStatus(voicePath(ctx), ctx.env);
    return {
      values: { ...pick(status, ['configError', 'ready', 'mode', 'model', 'defaultModel', 'liveProvider',
        'effectiveLiveProvider', 'macosSpeech', 'languages', 'languagesSaved', 'defaultLanguages']),
        openaiSource: status.apiKey.source, elevenlabsSource: status.elevenlabsApiKey.source,
        shortcutConfigured: Boolean(status.shortcutToken) },
      choices: { liveProvider: ['auto', 'elevenlabs', 'openai', ...(status.macosSpeech?.supported ? ['macos'] : [])]
          .filter(liveProvider => voiceLiveProvider({ liveProvider }) === liveProvider),
        model: 'Transcription model id without spaces', languages: 'Language codes such as ko,en; null restores system languages' },
    };
  },
  async change(ctx, operation, input = {}) {
    if (operation === 'rotate-token') updateVoiceConfig(voicePath(ctx), { rotateToken: true });
    else if (operation === 'save') {
      const patch = pick(input, ['model', 'liveProvider', 'languages', 'openaiApiKey', 'elevenlabsApiKey']);
      if (!Object.keys(patch).length || Object.keys(patch).length !== Object.keys(input).length)
        throw new Error('Provide one or more supported voice settings.');
      updateVoiceConfig(voicePath(ctx), patch);
    } else throw new Error('Unknown voice operation.');
    return (await voice.show(ctx)).values;
  },
};

const calls = {
  description: 'Live call readiness and voice choices. Configure the bridge, effort and voice under companions.',
  operations: {
    dial: 'Dial companion with optional voice id. Saves private LiveKit join details for the client.',
    answer: 'Answer callId and save private LiveKit join details for the client.',
    decline: 'Decline ringing callId.',
    hangup: 'End active callId.',
  },
  async show(ctx) {
    const [people, live] = await Promise.all([post(ctx, 'call/companions'), post(ctx, 'call/live')]);
    return {
      values: { companions: people.map(person => pick(person, ['id', 'title', 'ready', 'reason', 'voiceId', 'model'])),
        live: live.map(call => pick(call, ['id', 'companion', 'status', 'voice', 'createdAt', 'direction'])) },
      choices: { voices: Object.fromEntries(people.map(person => [person.id,
        (person.voices ?? []).map(v => pick(v, ['id', 'label', 'ready', 'reason']))])) },
    };
  },
  async change(ctx, operation, input = {}) {
    if (!Object.hasOwn(calls.operations, operation)) throw new Error('Unknown call operation.');
    const join = operation === 'dial' || operation === 'answer';
    const save = join ? await privateOutput(ctx) : null;
    const result = await post(ctx, `call/${operation}`, pick(input, ['companion', 'voice', 'callId']));
    if (!join) return { callId: input.callId };
    if (!result.token || result.token === '[redacted]') throw new Error('No call join credential returned.');
    return { callId: result.call.id, joinFile: await save('join.json', JSON.stringify(pick(result, ['url', 'room', 'token']))) };
  },
};

const nextStep = {
  'not-installed': 'Use tailscale install, then sign in on both devices.',
  stopped: 'Use tailscale open and connect.',
  'needs-approval': 'Approve this device in the Tailscale admin console.',
  'needs-login': 'Use tailscale open and sign in on the same tailnet as the phone.',
  'needs-https': 'Enable MagicDNS and HTTPS certificates at dnsAdminUrl.',
  'enabling-serve': 'Check Tailscale Serve routing to this desktop and retry show.',
  ready: 'Use phone pair, then scan the private QR in the mobile app.',
};

const tailscale = {
  description: 'Tailscale installation, sign-in, DNS, HTTPS and Serve readiness for mobile pairing.',
  operations: {
    install: 'Start the desktop installer or return a download URL for manual installation.',
    open: 'Open Tailscale for sign-in or return its download URL.',
  },
  async show(ctx) {
    const { tailscale } = await ctx.request('/rubato/app/mobile-setup');
    return { values: tailscale, choices: { state: Object.keys(nextStep) }, next: nextStep[tailscale.state] };
  },
  async change(ctx, operation) {
    if (!Object.hasOwn(tailscale.operations, operation)) throw new Error('Unknown Tailscale operation.');
    return post(ctx, `app/tailscale-${operation}`);
  },
};

const phone = {
  description: 'Mobile downloads and Tailscale HTTPS pairing. QR and link files are secrets; open locally, never paste into logs or chat.',
  operations: {
    pair: 'Issue a single-use pairing URL and QR PNG with optional label. Show qrFile privately. Returns urlFile and expiration; includeUrl:true also returns the one-time URL for direct delivery.',
  },
  async show(ctx) {
    const { platform, apk, testflightUrl, tailscale } = await ctx.request('/rubato/app/mobile-setup');
    return { values: { platform, apk, testflightUrl, tailscale }, choices: { canPair: tailscale.state === 'ready' },
      next: nextStep[tailscale.state] };
  },
  async change(ctx, operation, { label = 'Rubato phone', includeUrl = false } = {}) {
    if (operation !== 'pair') throw new Error('Unknown phone operation.');
    if (typeof label !== 'string' || !label.trim()) throw new Error('Provide a non-empty pairing label.');
    if (typeof includeUrl !== 'boolean') throw new Error('includeUrl must be boolean.');
    const { tailscale: network } = await ctx.request('/rubato/app/mobile-setup');
    if (network.state !== 'ready') throw new Error(nextStep[network.state] ?? 'Check Tailscale HTTPS readiness.');
    const url = new URL(network.httpsUrl);
    if (url.protocol !== 'https:' || url.hostname !== network.dnsName || url.username || url.password || url.search || url.hash)
      throw new Error('Invalid Tailscale HTTPS endpoint.');
    const encode = loadQrEncoder();
    const save = await privateOutput(ctx);
    const { id, credential, expiresAt } = await post(ctx, 'device/pair', { label: label.trim() });
    if (!credential || credential === '[redacted]' || !id || !expiresAt) throw new Error('Invalid pairing response.');
    url.pathname = '/pair';
    url.hash = new URLSearchParams({ token: credential }).toString();
    const qrFile = await save('pair.png', encode(url.href));
    const urlFile = await save('pair.txt', url.href);
    return { id, expiresAt, qrFile, urlFile, ...(includeUrl ? { pairingUrl: url.href } : {}) };
  },
};

const push = {
  description: 'Notification switches and sounds on each paired phone.',
  operations: { preferences: 'Patch {deviceId, preferences:{threads?, companionThreads?, companionMessages?, companionCalls?, liveActivity?, threadSound?, companionMessageSound?}}.' },
  async show(ctx) {
    const { phones } = await post(ctx, 'push/status');
    return { values: phones.map(phone => pick(phone, ['deviceId', 'label', 'preferences'])),
      choices: { switches: PUSH_KINDS, sound: ['mac', 'default', 'builtin:completion', 'builtin:input'] } };
  },
  change(ctx, operation, { deviceId, preferences }) {
    if (typeof deviceId !== 'string' || !deviceId || !preferences || typeof preferences !== 'object' ||
        Array.isArray(preferences) || !Object.keys(preferences).length) throw new Error('Supply deviceId and a preferences patch.');
    const valid = normalizePreferences(preferences);
    if (Object.entries(preferences).some(([key, value]) => !Object.hasOwn(valid, key) || valid[key] !== value))
      throw new Error('Invalid phone preference. Use show push for switches and sound choices.');
    return post(ctx, 'push/preferences', { deviceId, preferences });
  },
};

export const domains = { push, companions, 'external-companions': external, voice, calls, tailscale, phone };
