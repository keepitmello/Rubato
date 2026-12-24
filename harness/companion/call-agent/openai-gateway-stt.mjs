import { APIConnectionError, DEFAULT_API_CONNECT_OPTIONS, stt } from '@livekit/agents';
import * as openai from '@livekit/agents-plugin-openai';

// The OpenAI plugin takes a static key, including on its automatic socket retries.
// Keep LiveKit's retry loop on the outer stream, and give each stock plugin
// stream one attempt with a fresh key. The caller's audio/recognition stream stays open.
export class GatewayOpenAiStt extends stt.STT {
  label = 'openai.STT';
  #streams = new Set();
  #keyterms = [];

  constructor(options, credential) {
    super({ streaming: true, interimResults: true, alignedTranscript: false, keyterms: true });
    this.options = options;
    this.credential = credential;
  }

  get model() { return this.options.model; }
  get provider() { return 'api.openai.com'; }

  _updateSessionKeyterms(keyterms) {
    this.#keyterms = keyterms;
    for (const stream of this.#streams) stream.engine?._updateSessionKeyterms(keyterms);
  }

  stream({ connOptions = DEFAULT_API_CONNECT_OPTIONS, language } = {}) {
    const stream = new GatewayOpenAiStream(this, connOptions, language, () => this.#keyterms,
      () => this.#streams.delete(stream));
    this.#streams.add(stream);
    return stream;
  }

  async _recognize() { throw new Error('OpenAI gateway transcription requires a realtime stream'); }

  async close() {
    for (const stream of this.#streams) stream.close();
  }
}

class GatewayOpenAiStream extends stt.SpeechStream {
  label = 'openai.SpeechStream';
  #speaking = false;

  constructor(owner, connOptions, language, keyterms, onClose) {
    super(owner, undefined, connOptions);
    Object.assign(this, { owner, connOptions, language, keyterms, onClose });
  }

  close() {
    super.close();
    this.onClose();
  }

  async run() {
    const signal = this.abortSignal;
    if (signal.aborted) return;
    if (this.#speaking) {
      this.queue.put({ type: stt.SpeechEventType.END_OF_SPEECH });
      this.#speaking = false;
    }

    const apiKey = await this.owner.credential(signal);
    if (signal.aborted) return;
    const engine = new openai.STT({ ...this.owner.options, apiKey });
    this.engine = engine;
    // Child errors surface through terminalError; the parent alone reports errors to the call.
    engine.on('error', () => {});
    engine._updateSessionKeyterms(this.keyterms());
    const child = engine.stream({ connOptions: { ...this.connOptions, maxRetry: 0 }, language: this.language });
    child.startTimeOffset = this.startTimeOffset;
    const attempt = new AbortController();
    const stop = () => child.close();
    signal.addEventListener('abort', stop, { once: true });
    const input = this.#forwardInput(child, AbortSignal.any([signal, attempt.signal])).catch(error => {
      child.close();
      return error;
    });
    try {
      for await (const event of child) {
        if (signal.aborted) return;
        if (event.type === stt.SpeechEventType.START_OF_SPEECH) this.#speaking = true;
        if (event.type === stt.SpeechEventType.END_OF_SPEECH) this.#speaking = false;
        this.queue.put(event);
      }
      if (!signal.aborted && child.terminalError) throw child.terminalError;
    } finally {
      signal.removeEventListener('abort', stop);
      attempt.abort();
      child.close();
      const inputError = await input;
      await engine.close();
      this.engine = undefined;
      if (inputError && !signal.aborted && !child.terminalError)
        throw new APIConnectionError({ message: 'Could not forward call audio to OpenAI STT' });
    }
  }

  async #forwardInput(child, signal) {
    try {
      while (!signal.aborted) {
        const { value, done } = await this.input.next({ signal });
        if (signal.aborted) return;
        if (done) { child.endInput(); return; }
        if (value === stt.SpeechStream.FLUSH_SENTINEL) child.flush();
        else child.pushFrame(value);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
