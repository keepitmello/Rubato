// LiveKit STT adapter backed by Rubato's macOS native on-device speech helper
// (`macos-stt/main.swift` compiled to `vendor/macos-stt/rubato-macos-stt`).
// Audio stays on this Mac: frames are resampled to 16 kHz mono Int16 PCM and
// piped over stdin/stdout NDJSON to the helper, which uses Apple's official
// SpeechAnalyzer (macOS 26+) with SFSpeechRecognizer on-device fallback.
import { execFile, spawn } from 'node:child_process';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { APIError, APIConnectionError, DEFAULT_API_CONNECT_OPTIONS, VADEventType, stt } from '@livekit/agents';
import { findExecutable } from './executables.mjs';

const execFileAsync = promisify(execFile);

export const MACOS_STT_SAMPLE_RATE = 16000;
export const MACOS_STT_MODEL = 'macos-on-device';
export const MACOS_STT_BINARY = 'rubato-macos-stt';
export const MACOS_STT_VENDOR_DIR = 'macos-stt';

const CHILD_KILL_MS = 1500;
const MAX_STDERR_BYTES = 4096;
const NON_RETRYABLE_CODES = new Set([
  'unsupported-platform',
  'unsupported-locale',
  'on-device-unavailable',
  'not-authorized',
  'invalid-arguments',
]);

const DEFAULT_REGION_BY_LANG = Object.freeze({
  ar: 'ar-SA',
  cs: 'cs-CZ',
  da: 'da-DK',
  de: 'de-DE',
  el: 'el-GR',
  en: 'en-US',
  es: 'es-ES',
  fi: 'fi-FI',
  fr: 'fr-FR',
  he: 'he-IL',
  hi: 'hi-IN',
  hu: 'hu-HU',
  id: 'id-ID',
  it: 'it-IT',
  ja: 'ja-JP',
  ko: 'ko-KR',
  ms: 'ms-MY',
  nb: 'nb-NO',
  nl: 'nl-NL',
  no: 'nb-NO',
  pl: 'pl-PL',
  pt: 'pt-BR',
  ro: 'ro-RO',
  ru: 'ru-RU',
  sk: 'sk-SK',
  sv: 'sv-SE',
  th: 'th-TH',
  tr: 'tr-TR',
  uk: 'uk-UA',
  vi: 'vi-VN',
  zh: 'zh-CN',
});

/**
 * Locate the compiled macOS speech helper binary: explicit env override first,
 * then this installation's vendored binary, then PATH. Returns null off macOS.
 */
export function findMacOsSttBinary(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== 'darwin') return null;
  return findExecutable(MACOS_STT_BINARY, env, {
    override: env.RUBATO_MACOS_STT_BIN,
    vendor: MACOS_STT_VENDOR_DIR,
    searchPath: true,
    ...options,
    platform,
  });
}

/** Normalize a language code or BCP-47 tag (e.g. 'ko', 'ko_KR', ['ko', 'en']) to a macOS locale tag. */
export function resolveMacOsLocale(languages, env = process.env) {
  const list = Array.isArray(languages)
    ? languages
    : typeof languages === 'string'
      ? languages.split(/[\s,]+/)
      : [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim().replace(/_/g, '-');
    if (!cleaned) continue;
    const parts = cleaned.split('-').filter(Boolean);
    if (parts.length === 1) {
      const lang = parts[0].toLowerCase();
      if (DEFAULT_REGION_BY_LANG[lang]) return DEFAULT_REGION_BY_LANG[lang];
      if (/^[a-z]{2,3}$/.test(lang)) return lang;
    } else if (/^[a-z]{2,3}$/i.test(parts[0])) {
      const [lang, ...rest] = parts;
      return [
        lang.toLowerCase(),
        ...rest.map((part, idx) => (
          part.length === 2
            ? part.toUpperCase()
            : idx === 0 && part.length === 4
              ? part[0].toUpperCase() + part.slice(1).toLowerCase()
              : part
        )),
      ].join('-');
    }
  }
  const envLocale = (env.LC_ALL || env.LC_MESSAGES || env.LANG || '').split('.')[0].replace(/_/g, '-').trim();
  if (envLocale && envLocale !== 'C' && envLocale !== 'POSIX') {
    return resolveMacOsLocale([envLocale], {});
  }
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().locale;
    if (resolved) return resolveMacOsLocale([resolved], {});
  } catch {}
  return 'en-US';
}

/** Sanitize hint keywords for on-device contextual biasing. */
export function sanitizeMacOsHints(keywords = [], maxHints = 50) {
  return [...new Set((keywords ?? [])
    .filter(word => typeof word === 'string')
    .map(word => word.trim())
    .filter(word => word.length > 0 && word.length <= 64 && !/[\r\n]/.test(word)))]
    .slice(0, maxHints);
}

/** Convert a LiveKit AudioFrame (16-bit signed PCM) to mono Int16LE Buffer. */
export function frameToMonoInt16Buffer(frame) {
  const { data, channels = 1 } = frame;
  if (!data || data.length === 0) return Buffer.alloc(0);
  if (channels <= 1) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  const samplesPerChannel = Math.floor(data.length / channels);
  const mono = new Int16Array(samplesPerChannel);
  for (let i = 0; i < samplesPerChannel; i++) {
    let sum = 0;
    const base = i * channels;
    for (let ch = 0; ch < channels; ch++) sum += data[base + ch];
    mono[i] = Math.round(sum / channels);
  }
  return Buffer.from(mono.buffer, mono.byteOffset, mono.byteLength);
}

/**
 * Probe whether macOS on-device speech recognition is available on this host.
 * Never captures microphone audio or triggers UI prompts.
 */
export async function probeMacOsStt({
  env = process.env,
  platform = process.platform,
  binary = findMacOsSttBinary(env, { platform }),
  locale = null,
  timeoutMs = 5000,
  execFileImpl = execFileAsync,
} = {}) {
  if (platform !== 'darwin') {
    return {
      available: false,
      platform,
      binary: null,
      backend: null,
      compiledSpeechAnalyzer: false,
      locale: locale ?? null,
      reason: 'macOS on-device speech recognition is only supported on macOS',
    };
  }
  if (!binary) {
    return {
      available: false,
      platform,
      binary: null,
      backend: null,
      compiledSpeechAnalyzer: false,
      locale: locale ?? null,
      reason: 'macOS speech helper binary not found (build harness/companion/call-agent/macos-stt or set RUBATO_MACOS_STT_BIN)',
    };
  }
  const args = ['--probe'];
  if (locale) args.push('--locale', locale);
  try {
    const { stdout } = await execFileImpl(binary, args, { env, timeout: timeoutMs, encoding: 'utf8' });
    const parsed = JSON.parse(String(stdout ?? '').trim());
    return {
      available: Boolean(parsed?.available),
      platform,
      binary,
      backend: typeof parsed?.backend === 'string' ? parsed.backend : null,
      compiledSpeechAnalyzer: Boolean(parsed?.compiledSpeechAnalyzer),
      locale: typeof parsed?.locale === 'string' ? parsed.locale : locale,
      installedLocales: Array.isArray(parsed?.installedLocales) ? parsed.installedLocales : [],
      authorizationStatus: typeof parsed?.authorizationStatus === 'string' ? parsed.authorizationStatus : null,
      reason: typeof parsed?.reason === 'string' ? parsed.reason : null,
    };
  } catch (error) {
    return {
      available: false,
      platform,
      binary,
      backend: null,
      compiledSpeechAnalyzer: false,
      locale: locale ?? null,
      reason: `macOS speech helper probe failed: ${error?.message ?? error}`,
    };
  }
}

function speechAlternative(text, language) {
  return { text, language, startTime: 0, endTime: 0, confidence: 0 };
}

function stopHelperProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try { child.kill('SIGTERM'); } catch {}
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch {}
    }
  }, CHILD_KILL_MS);
  timer.unref?.();
}

export class MacOsStt extends stt.STT {
  label = 'macos.STT';
  #streams = new Set();
  #sessionKeyterms = [];
  #backend = null;

  constructor(options = {}) {
    super({
      streaming: true,
      interimResults: true,
      alignedTranscript: false,
      keyterms: true,
    });
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    const binary = options.binary ?? findMacOsSttBinary(env, { platform });
    this.options = {
      env,
      platform,
      binary,
      locale: options.locale ?? resolveMacOsLocale(options.languages ?? options.language, env),
      keywords: sanitizeMacOsHints(options.keywords),
      vad: options.vad ?? null,
      backend: options.backend ?? env.RUBATO_MACOS_STT_BACKEND ?? 'auto',
      spawnImpl: options.spawnImpl ?? spawn,
      extraArgs: Array.isArray(options.extraArgs) ? options.extraArgs : [],
    };
  }

  get model() {
    return this.#backend ? `macos:${this.#backend}` : MACOS_STT_MODEL;
  }

  get provider() {
    return 'apple.speech';
  }

  get locale() {
    return this.options.locale;
  }

  get binary() {
    return this.options.binary;
  }

  /** @internal */
  _setDetectedBackend(backend) {
    if (typeof backend === 'string' && backend) this.#backend = backend;
  }

  _updateSessionKeyterms(keyterms) {
    this.#sessionKeyterms = sanitizeMacOsHints(keyterms);
    const merged = this.#mergedHints();
    for (const stream of this.#streams) stream._updateHints(merged);
  }

  #mergedHints() {
    return sanitizeMacOsHints([...this.options.keywords, ...this.#sessionKeyterms]);
  }

  stream({ connOptions = DEFAULT_API_CONNECT_OPTIONS, language } = {}) {
    const locale = language ? resolveMacOsLocale([language], this.options.env) : this.options.locale;
    const stream = new MacOsSpeechStream(
      this,
      { ...this.options, locale, hints: this.#mergedHints() },
      connOptions,
      () => this.#streams.delete(stream),
    );
    this.#streams.add(stream);
    return stream;
  }

  async _recognize(buffer, abortSignal) {
    const frames = Array.isArray(buffer) ? buffer : [buffer];
    const stream = this.stream({ connOptions: { ...DEFAULT_API_CONNECT_OPTIONS, maxRetry: 0 } });
    const onAbort = () => stream.close();
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    try {
      for (const frame of frames) {
        if (abortSignal?.aborted) break;
        stream.pushFrame(frame);
      }
      stream.endInput();
      const finals = [];
      let lastInterim = '';
      for await (const event of stream) {
        const text = event.alternatives?.[0]?.text?.trim();
        if (!text) continue;
        if (event.type === stt.SpeechEventType.FINAL_TRANSCRIPT) finals.push(text);
        else if (event.type === stt.SpeechEventType.INTERIM_TRANSCRIPT) lastInterim = text;
      }
      if (stream.terminalError) throw stream.terminalError;
      const combined = finals.length ? finals.join(' ') : lastInterim;
      return {
        type: stt.SpeechEventType.FINAL_TRANSCRIPT,
        alternatives: [speechAlternative(combined, this.options.locale)],
      };
    } finally {
      abortSignal?.removeEventListener('abort', onAbort);
      stream.close();
    }
  }

  async close() {
    for (const stream of [...this.#streams]) stream.close();
    this.#streams.clear();
  }
}

export class MacOsSpeechStream extends stt.SpeechStream {
  label = 'macos.SpeechStream';
  #owner;
  #options;
  #onClose;
  #child = null;
  #speaking = false;
  #resolvedLocale;

  constructor(owner, options, connOptions, onClose = () => {}) {
    super(owner, MACOS_STT_SAMPLE_RATE, connOptions);
    this.#owner = owner;
    this.#options = options;
    this.#onClose = onClose;
    this.#resolvedLocale = options.locale;
  }

  /** @internal */
  _updateHints(terms) {
    this.#send({ type: 'hints', terms });
  }

  close() {
    super.close();
    try { this.resampler?.close?.(); } catch {}
    stopHelperProcess(this.#child);
    this.#onClose();
  }

  #send(payload) {
    const stdin = this.#child?.stdin;
    if (!stdin || stdin.destroyed || stdin.writableEnded) return false;
    try {
      stdin.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  #emitStartOfSpeech() {
    if (this.#speaking) return;
    this.#speaking = true;
    this.queue.put({ type: stt.SpeechEventType.START_OF_SPEECH });
  }

  #emitEndOfSpeech() {
    if (!this.#speaking) return;
    this.#speaking = false;
    this.queue.put({ type: stt.SpeechEventType.END_OF_SPEECH });
  }

  async run() {
    const signal = this.abortSignal;
    if (signal.aborted) return;
    if (this.#options.platform !== 'darwin') {
      throw new APIError('macOS on-device speech recognition is only supported on macOS', { retryable: false });
    }
    if (!this.#options.binary) {
      throw new APIError(
        'macOS speech helper binary not found (build harness/companion/call-agent/macos-stt or set RUBATO_MACOS_STT_BIN)',
        { retryable: false },
      );
    }

    const args = [
      '--stream',
      '--locale', this.#options.locale,
      '--sample-rate', String(MACOS_STT_SAMPLE_RATE),
      ...(this.#options.backend && this.#options.backend !== 'auto' ? ['--backend', this.#options.backend] : []),
      ...this.#options.extraArgs,
    ];
    const child = this.#options.spawnImpl(this.#options.binary, args, {
      env: this.#options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.#child = child;
    child.stdin?.on('error', () => {});

    let stderrBuf = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', chunk => {
      if (stderrBuf.length < MAX_STDERR_BYTES) stderrBuf += chunk.slice(0, MAX_STDERR_BYTES - stderrBuf.length);
    });

    const attempt = new AbortController();
    const attemptSignal = AbortSignal.any([signal, attempt.signal]);
    const onAbort = () => stopHelperProcess(child);
    signal.addEventListener('abort', onAbort, { once: true });

    const spawnError = new Promise((_resolve, reject) => {
      child.once('error', error => reject(new APIConnectionError({
        message: `Failed to start macOS speech helper: ${error.message}`,
        options: { retryable: false },
      })));
    });
    const exitPromise = new Promise(resolve => {
      child.once('exit', (code, sig) => resolve({ code, sig }));
    });

    if (this.#options.hints?.length) {
      this.#send({ type: 'hints', terms: this.#options.hints });
    }

    const vadStream = this.#options.vad ? this.#options.vad.stream() : null;
    const tasks = [
      this.#forwardInput(vadStream, attemptSignal),
      this.#readOutput(child, attemptSignal),
    ];
    if (vadStream) tasks.push(this.#forwardVad(vadStream, attemptSignal));

    let helperFatalError = null;
    try {
      const readTask = tasks[1].catch(error => { helperFatalError = error; throw error; });
      await Promise.race([
        spawnError,
        Promise.all([tasks[0], readTask, ...(tasks[2] ? [tasks[2]] : [])]),
      ]);
      const { code, sig } = await exitPromise;
      if (!signal.aborted && !helperFatalError && code !== 0 && code !== null) {
        const detail = stderrBuf.trim();
        throw new APIConnectionError({
          message: `macOS speech helper exited with code ${code}${detail ? `: ${detail}` : ''}`,
          options: { retryable: true },
        });
      }
      if (!signal.aborted && !helperFatalError && sig) {
        throw new APIConnectionError({
          message: `macOS speech helper terminated by signal ${sig}`,
          options: { retryable: true },
        });
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      attempt.abort();
      vadStream?.close();
      stopHelperProcess(child);
      await Promise.allSettled(tasks);
      this.#emitEndOfSpeech();
      this.#child = null;
    }
  }

  async #forwardInput(vadStream, signal) {
    try {
      while (!signal.aborted) {
        const { value, done } = await this.input.next({ signal });
        if (signal.aborted) return;
        if (done) {
          try { vadStream?.endInput(); } catch {}
          this.#send({ type: 'finish' });
          try { this.#child?.stdin?.end(); } catch {}
          return;
        }
        if (value === stt.SpeechStream.FLUSH_SENTINEL) {
          try { vadStream?.flush(); } catch {}
          this.#send({ type: 'commit' });
          continue;
        }
        if (vadStream) {
          try { vadStream.pushFrame(value); } catch {}
        }
        const pcm = frameToMonoInt16Buffer(value);
        if (pcm.length > 0) {
          this.#send({ type: 'audio', pcm: pcm.toString('base64') });
        }
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  async #forwardVad(vadStream, signal) {
    try {
      for await (const ev of vadStream) {
        if (signal.aborted) return;
        if (ev.type === VADEventType.START_OF_SPEECH) {
          this.#emitStartOfSpeech();
        } else if (ev.type === VADEventType.END_OF_SPEECH) {
          this.#send({ type: 'commit' });
          this.#emitEndOfSpeech();
        }
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  async #readOutput(child, signal) {
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const onAbort = () => rl.close();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      for await (const line of rl) {
        if (signal.aborted) return;
        const trimmed = line.trim();
        if (!trimmed) continue;
        let event;
        try { event = JSON.parse(trimmed); }
        catch { continue; }
        if (event.type === 'ready') {
          if (typeof event.locale === 'string' && event.locale) this.#resolvedLocale = event.locale;
          this.#owner._setDetectedBackend(event.backend);
          this.markProviderProgress();
        } else if (event.type === 'interim') {
          const text = typeof event.text === 'string' ? event.text.trim() : '';
          if (!text) continue;
          if (!this.#options.vad) this.#emitStartOfSpeech();
          this.queue.put({
            type: stt.SpeechEventType.INTERIM_TRANSCRIPT,
            alternatives: [speechAlternative(text, this.#resolvedLocale)],
          });
        } else if (event.type === 'final') {
          const text = typeof event.text === 'string' ? event.text.trim() : '';
          if (!text) continue;
          if (!this.#options.vad) this.#emitStartOfSpeech();
          this.queue.put({
            type: stt.SpeechEventType.FINAL_TRANSCRIPT,
            alternatives: [speechAlternative(text, this.#resolvedLocale)],
          });
          this.markProviderProgress();
          if (!this.#options.vad) this.#emitEndOfSpeech();
        } else if (event.type === 'error') {
          const retryable = !NON_RETRYABLE_CODES.has(event.code) && event.retryable !== false;
          const err = new APIError(event.message || 'macOS speech recognition failed', { retryable });
          if (event.fatal !== false) throw err;
        } else if (event.type === 'done') {
          return;
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      rl.close();
    }
  }
}
