import { formatReadToolLabel } from "@t3tools/shared/toolActivityCopy";

import { m } from "../../i18n/messages";

// What the phone tells the person when the Mac's voice service says no. The Mac's Settings
// is where every one of these is fixed; the phone has no voice settings of its own.
export const MAC_VOICE_SETUP_HINT = "In Rubato on your Mac, open Settings › Voice input.";
export const MAC_VOICE_SETUP_HINT_KO = "Mac의 Rubato에서 설정 › 음성 입력을 여세요.";

function isKoreanLocale(locale?: string): boolean {
  if (typeof locale === "string" && locale.trim().length > 0) {
    return locale.trim().toLowerCase().startsWith("ko");
  }
  return /[\uac00-\ud7a3]/u.test(formatReadToolLabel("x", 0, m));
}

export function macVoiceUnpairedMessage(locale?: string): string {
  return isKoreanLocale(locale)
    ? "먼저 Mac과 휴대폰을 페어링하세요: 스레드 › 환경 추가."
    : "Pair this phone with your Mac first: Threads › Add environment.";
}

/** The Mac's error code (or a missing answer) as a line a person can act on. Never the raw body. */
export function macVoiceFailureMessage(status: number | null, code: string, locale?: string): string {
  if (isKoreanLocale(locale)) {
    if (status === null) {
      return "Mac에 연결할 수 없습니다. Mac에서 Rubato가 열려 있고 휴대폰이 같은 네트워크나 Tailscale에 연결되어 있는지 확인하세요.";
    }
    if (code === "missing-api-key") {
      return `음성 입력용 OpenAI API 키를 추가하세요. ${MAC_VOICE_SETUP_HINT_KO}`;
    }
    if (code === "api-key-rejected") {
      return `OpenAI에서 음성 입력 API 키를 확인할 수 없습니다. ${MAC_VOICE_SETUP_HINT_KO}`;
    }
    if (code === "model-not-found") {
      return `OpenAI에서 음성 입력 모델을 찾을 수 없습니다. ${MAC_VOICE_SETUP_HINT_KO}`;
    }
    if (status === 429 || code === "rate-limited") {
      return `오늘 기본 음성 입력 한도에 도달했습니다. 무제한으로 쓰려면 OpenAI API 키를 추가하세요. ${MAC_VOICE_SETUP_HINT_KO}`;
    }
    if (status === 503 || code === "voice-not-configured" || code === "missing-model" || code === "voice-unavailable") {
      return `Mac에 음성 입력이 아직 설정되어 있지 않습니다. ${MAC_VOICE_SETUP_HINT_KO}`;
    }
    if (status === 401 || status === 403) {
      return "Mac에서 이 휴대폰의 음성 입력을 허용하지 않습니다. 휴대폰을 Mac과 다시 페어링하세요.";
    }
    return "Mac에서 받아쓰기를 시작할 수 없습니다.";
  }
  if (status === null) return "Your Mac could not be reached. Check that Rubato is open on the Mac and that this phone is on its network or Tailscale.";
  if (code === "missing-api-key") return `Add an OpenAI API key for voice input. ${MAC_VOICE_SETUP_HINT}`;
  if (code === "api-key-rejected") return `OpenAI did not accept the voice input API key. ${MAC_VOICE_SETUP_HINT}`;
  if (code === "model-not-found") return `OpenAI does not know the voice input model. ${MAC_VOICE_SETUP_HINT}`;
  if (status === 429 || code === "rate-limited") {
    return `Daily built-in voice limit reached. Add your own OpenAI API key for unlimited voice input. ${MAC_VOICE_SETUP_HINT}`;
  }
  if (status === 503 || code === "voice-not-configured" || code === "missing-model" || code === "voice-unavailable") {
    return `Voice input is not set up on your Mac yet. ${MAC_VOICE_SETUP_HINT}`;
  }
  if (status === 401 || status === 403) return "Your Mac did not allow voice input from this phone. Pair the phone with the Mac again.";
  return "Your Mac could not start dictation.";
}
