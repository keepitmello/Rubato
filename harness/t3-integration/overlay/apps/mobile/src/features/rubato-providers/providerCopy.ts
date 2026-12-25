// Localization helper for mobile Settings > Providers.
// Reads canonical Korean wording from `@t3tools/shared/rubatoI18n.ko.json` first,
// with local fallback following `harness/t3-integration/i18n/glossary.md` so both
// Korean and English read cleanly without mixing languages.
import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import { useLocale } from "gt-react-native";
import { useCallback } from "react";

import type { AgyAccountState } from "@t3tools/shared/rubatoAgyAccounts";
import type { ConnectionState, ProviderAccount } from "./rubatoAuthClient";
import type { ProviderRowBadge } from "./rubatoProvidersLogic";

const EXACT: Readonly<Record<string, string>> = dictionary.exact;

const KO_FALLBACK: Readonly<Record<string, string>> = {
  Providers: "프로바이더",
  Refresh: "새로고침",
  Retry: "다시 시도하기",
  Connected: "연결됨",
  "Not connected": "연결되지 않음",
  "Needs sign-in": "로그인 필요",
  "Rate limited": "사용량 제한됨",
  Checking: "확인 중",
  Off: "꺼짐",
  Accounts: "계정",
  "Add account": "계정 추가하기",
  "Add Google account": "Google 계정 추가하기",
  "Google account": "Google 계정",
  Connect: "연결하기",
  "Sign in": "로그인하기",
  "Change Google account": "Google 계정 바꾸기",
  "Sign out": "로그아웃하기",
  "Check connection": "연결 확인하기",
  "Use only this account": "이 계정만 사용하기",
  "Use all accounts": "모든 계정 사용하기",
  Pinned: "고정됨",
  Rename: "이름 바꾸기",
  "Account name": "계정 이름",
  "Remove account": "계정 삭제하기",
  Remove: "삭제하기",
  Save: "저장하기",
  Submit: "제출하기",
  Continue: "계속하기",
  Paste: "붙여넣기",
  Cancel: "취소하기",
  Close: "닫기",
  Back: "뒤로",
  Done: "완료",
  Recommended: "추천",
  "Main account": "기본 계정",
  "Sub account": "보조 계정",
  "Sub account 2": "보조 계정 2",
  "API key": "API 키",
  "Setup token": "setup-token",
  "Environment variable": "환경 변수",
  "Balance across accounts": "계정별 자동 분산",
  "New chats use the account with the most quota left.":
    "새 대화는 남은 사용량이 가장 많은 계정을 자동으로 사용합니다.",
  "Custom models": "사용자 지정 모델",
  "Add custom model": "사용자 지정 모델 추가하기",
  "Add model": "모델 추가하기",
  "Remove custom model": "사용자 지정 모델 삭제하기",
  "Model ID": "모델 ID",
  "Copy settings from": "설정 복사 원본",
  "Display name (optional)": "표시 이름 (선택)",
  "Defaults to model ID": "비워 두면 모델 ID 사용",
  "Uses the base model's limits and pricing. Replaced automatically when officially added.":
    "원본 모델의 한도와 가격 설정을 사용합니다. 공식 모델이 추가되면 자동으로 대체됩니다.",
  "No base models available for this provider yet.":
    "이 프로바이더에 복사할 기본 모델이 아직 없습니다.",
  "Sign in with device code": "기기 코드로 로그인하기",
  "Sign in with Claude account": "Claude 계정으로 로그인하기",
  "Sign in with browser": "브라우저로 로그인하기",
  "Add API key": "API 키 추가하기",
  "Paste setup token": "setup-token 붙여넣기",
  "Replace setup token": "setup-token 교체하기",
  Replace: "교체하기",
  "Replace setup token?": "setup-token을 교체할까요?",
  "Replaces the setup token currently saved on your Mac.":
    "Mac에 현재 저장된 setup-token을 덮어씁니다.",
  "A Claude setup token is already saved on your Mac. Saving a new token replaces it and signs out tools sharing the previous token.":
    "이 Mac에 이미 저장된 Claude setup-token이 있습니다. 새 토큰을 저장하면 기존 토큰을 덮어쓰며, 이전 토큰을 공유하던 도구에서도 로그아웃됩니다.",
  "The existing Claude setup token on your Mac will be overwritten. Your OAuth accounts stay untouched.":
    "이 Mac에 저장된 기존 Claude setup-token을 덮어씁니다. OAuth 계정은 그대로 유지됩니다.",
  "Starting…": "시작하는 중…",
  "Waiting for approval…": "승인을 기다리고 있습니다…",
  "Waiting for browser approval…": "브라우저 승인을 기다리고 있습니다…",
  "Reading provider accounts…": "프로바이더 계정을 불러오는 중입니다…",
  "Could not read provider accounts": "프로바이더 계정을 읽을 수 없습니다",
  "Check the connection and try again.": "연결 상태를 확인한 뒤 다시 시도하세요.",
  "Select a connected environment.": "연결된 환경을 선택하세요.",
  Environment: "환경",
  "Limited permissions": "권한이 제한됨",
  "This session can view providers but cannot change their settings.":
    "이 세션에서는 프로바이더를 볼 수 있지만 설정은 변경할 수 없습니다.",
  "Copy code": "코드 복사하기",
  "Copy link": "링크 복사하기",
  Copied: "복사됨",
  "Open verification page": "인증 페이지 열기",
  "Open sign-in page": "로그인 페이지 열기",
  "Enter this code on the verification page:": "인증 페이지에 아래 코드를 입력하세요:",
  "Copy the code, open the verification page, and approve sign-in. This screen updates automatically.":
    "코드를 복사한 뒤 인증 페이지를 열어 승인하세요. 승인이 끝나면 자동으로 완료됩니다.",
  "Approve sign-in in your browser, then return here. This screen updates automatically.":
    "브라우저에서 로그인을 승인한 뒤 이 화면으로 돌아오세요. 승인이 끝나면 자동으로 완료됩니다.",
  "Open the sign-in page, finish signing in, then paste the code shown by Anthropic below.":
    "로그인 페이지를 열어 인증을 마친 뒤, Anthropic 화면에 표시된 코드를 아래에 붙여넣으세요.",
  "Authorization code": "인증 코드",
  "Paste authorization code": "인증 코드를 붙여넣으세요",
  "Enter the API key to save on your Mac. It is not stored on this device.":
    "Mac에 저장할 API 키를 입력하세요. 이 기기에는 저장되지 않습니다.",
  "Paste a service account JSON or Vertex express API key. Stored in your Mac's Keychain.":
    "서비스 계정 JSON 또는 Vertex express API 키를 붙여넣으세요. Mac의 Keychain에 저장됩니다.",
  "Paste a token starting with sk-ant-oat…. Run `claude setup-token` on your Mac to generate one.":
    "sk-ant-oat…로 시작하는 토큰을 붙여넣으세요. Mac 터미널에서 `claude setup-token`을 실행해 발급할 수 있습니다.",
  "Token must start with sk-ant-oat….": "토큰은 sk-ant-oat…로 시작해야 합니다.",
  "Enter a value to continue.": "계속하려면 값을 입력하세요.",
  "Sign-in cancelled.": "로그인이 취소되었습니다.",
  "Sign-in failed. Try again.": "로그인에 실패했습니다. 다시 시도하세요.",
  "Reconnecting to Mac…": "Mac에 다시 연결하는 중입니다…",
  "Could not open the sign-in page.": "로그인 페이지를 열 수 없습니다.",
  "Could not copy to clipboard.": "클립보드에 복사할 수 없습니다.",
  "Could not read clipboard.": "클립보드를 읽을 수 없습니다.",
  "Could not send the answer. Try again.": "응답을 보낼 수 없습니다. 다시 시도하세요.",
  "Could not start sign-in. Try again.": "로그인을 시작할 수 없습니다. 다시 시도하세요.",
  "Could not update provider setting.": "프로바이더 설정을 변경할 수 없습니다.",
  "Could not check the account.": "계정 연결을 확인할 수 없습니다.",
  "Could not change the pinned account.": "고정 계정을 변경할 수 없습니다.",
  "Could not remove the account.": "계정을 삭제할 수 없습니다.",
  "Could not rename the account.": "계정 이름을 바꿀 수 없습니다.",
  "Could not add custom model.": "사용자 지정 모델을 추가할 수 없습니다.",
  "Could not remove custom model.": "사용자 지정 모델을 삭제할 수 없습니다.",
  "Use provider": "프로바이더 사용",
  "Hide its models from pickers while keeping the login saved.":
    "로그인은 유지한 채 모델 목록에서만 숨깁니다.",
  "Final localhost URL": "최종 localhost URL",
  "After signing in, copy the final localhost URL from your browser's address bar and paste it here.":
    "로그인을 마친 뒤 브라우저 주소창의 최종 localhost URL을 복사해 아래에 붙여넣으세요.",
  "Preparing Google sign-in…": "Google 로그인을 준비하는 중입니다…",
  "Antigravity is not installed on this Mac. Install or configure it on your Mac first.":
    "이 Mac에 Antigravity가 설치되어 있지 않습니다. 먼저 Mac에서 설치하거나 경로를 설정하세요.",
  "Show value": "값 보기",
  "Hide value": "값 숨기기",
  "Account actions": "계정 작업",
  "Choose a sign-in method": "로그인 방법 선택",
  "Connection check": "연결 확인",
  Working: "정상 연결됨",
  "Cannot pre-check": "사전 확인 불가",
  "Needs attention": "확인 필요",
  "Updating…": "업데이트 중…",
  "Provider connected.": "프로바이더가 연결되었습니다.",
  "Connected!": "연결되었습니다!",
  "Remove this account?": "이 계정을 삭제할까요?",
  "Sign out?": "로그아웃할까요?",
  "Running threads sharing this sign-in will stop. Thread history is kept.":
    "이 로그인을 공유하는 실행 중 스레드가 중단됩니다. 대화 기록은 유지됩니다.",
  "Rename account": "계정 이름 바꾸기",
  "Leave blank to use the default name.": "비워 두면 기본 이름을 사용합니다.",
};

/**
 * English keys used by mobile Settings > Providers that `shell-settings-owner`
 * can sync into `packages/shared/src/rubatoI18n.ko.json`.
 */
export const MOBILE_PROVIDERS_I18N_ENTRIES: Readonly<Record<string, string>> = KO_FALLBACK;

export function translateProviderString(ko: boolean, english: string): string {
  if (!ko) return english;
  return EXACT[english] ?? KO_FALLBACK[english] ?? english;
}

export function useProviderCopy() {
  const ko = useLocale().startsWith("ko");
  const t = useCallback((english: string) => translateProviderString(ko, english), [ko]);
  return { ko, t };
}

export function formatAccountCount(ko: boolean, count: number): string {
  if (ko) return `계정 ${count}개`;
  return count === 1 ? "1 account" : `${count} accounts`;
}

export function formatConnectTitle(ko: boolean, providerName: string): string {
  return ko ? `${providerName} 연결하기` : `Connect ${providerName}`;
}

export function formatBasedOn(ko: boolean, baseLabel: string): string {
  return ko ? `원본: ${baseLabel}` : `Based on ${baseLabel}`;
}

export function formatAccountRemoveMessage(
  ko: boolean,
  providerName: string,
  account: Pick<ProviderAccount, "name" | "source">,
): string {
  if (account.source === "setup-token") {
    return ko
      ? `이 ${providerName} 계정을 삭제할까요? 같은 로그인을 쓰는 다른 도구에서도 로그아웃됩니다.`
      : `Remove this ${providerName} account? Other tools using the same sign-in will also sign out.`;
  }
  return ko
    ? `${providerName} 계정 '${account.name}'을(를) 삭제할까요? 다시 사용하려면 재로그인이 필요합니다.`
    : `Remove the ${providerName} account '${account.name}'? You will need to sign in again to use it.`;
}

export function formatAgyRemoveMessage(ko: boolean, accountName: string): string {
  return ko
    ? `Antigravity에서 '${accountName}' 계정을 삭제할까요? 나중에 다시 로그인할 수 있습니다.`
    : `Remove '${accountName}' from Antigravity? You can sign in again later.`;
}

export function formatCustomModelRemoveMessage(ko: boolean, modelId: string): string {
  return ko
    ? `사용자 지정 모델 '${modelId}'을(를) 삭제할까요?`
    : `Remove custom model '${modelId}'?`;
}

export function formatConnectionState(ko: boolean, state: ConnectionState): string {
  switch (state) {
    case "connected":
      return translateProviderString(ko, "Connected");
    case "blocked":
      return translateProviderString(ko, "Rate limited");
    case "stale":
      return translateProviderString(ko, "Needs sign-in");
    case "absent":
      return translateProviderString(ko, "Not connected");
  }
}

export function formatAgyAccountState(ko: boolean, state: AgyAccountState): string {
  switch (state) {
    case "connected":
      return translateProviderString(ko, "Connected");
    case "checking":
      return translateProviderString(ko, "Checking");
    case "signin":
    case "absent":
      return translateProviderString(ko, "Needs sign-in");
    case "off":
      return translateProviderString(ko, "Off");
  }
}

export function formatProviderRowBadge(ko: boolean, badge: ProviderRowBadge): string | undefined {
  switch (badge.kind) {
    case "none":
      return undefined;
    case "off":
      return translateProviderString(ko, "Off");
    case "accounts":
      return formatAccountCount(ko, badge.count);
    case "state":
      if (badge.state === "signin") return translateProviderString(ko, "Needs sign-in");
      if (badge.state === "checking") return translateProviderString(ko, "Checking");
      return formatConnectionState(ko, badge.state);
  }
}

export function formatCredentialType(ko: boolean, type: ProviderAccount["type"]): string | null {
  if (type === "oauth") return "OAuth";
  if (type === "api_key") return translateProviderString(ko, "API key");
  if (type === "setup-token") return translateProviderString(ko, "Setup token");
  return null;
}
