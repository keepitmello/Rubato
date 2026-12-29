// The phone's half of pairing through Tailscale (tailscale-edits.mjs beside apply.mjs): the Add
// environment screen says to put Tailscale on this phone too, links to it, and shows a Tailscale name
// as the address to type instead of a home network one.
export const mobileTailscaleOverlays = [];

export const mobileTailscaleEdits = {
  'apps/mobile/src/features/connection/ConnectionsNewRouteScreen.tsx': [
    ['import { useMessages, T, useGT } from "gt-react-native";\n',
      'import { useMessages, T, useGT, useLocale } from "gt-react-native";\n', 'replace'],
    ['  const { connectionPairingUrl, onChangeConnectionPairingUrl, onConnectPress } =\n',
      '  const pairingKo = useLocale().startsWith("ko");\n'],
    ['          <PairingScanCard\n',
      '          <Text textRole="footnote" className="px-4 text-foreground-muted">\n' +
      '            {pairingKo ? "컴퓨터에서 QR 코드 열기: 설정 → 연결 및 기기 → 기기 추가하기" : "On your computer, open Settings → Connections & Devices → Add device."}\n' +
      '          </Text>\n'],
    ['  const hint = gt`On desktop, open Sharing & access or run ${{ command: "t3 pair" }}.`;\n',
      '  const hint = useLocale().startsWith("ko") ? "컴퓨터에 표시된 QR 코드를 스캔하세요." : "Scan the QR code on your computer.";\n', 'replace'],
    ['                placeholder="192.168.1.100:3773"\n',
      '                placeholder="desktop.tail1234.ts.net"\n', 'replace'],
    ['                  : gt`For machines on your local network or tailnet. The machine keeps its own provider credentials.`)}\n            </Text>\n',
      '                  : gt`Install Tailscale on this phone and sign in with the same account as your desktop. Then this phone reaches it from anywhere.`)}\n            </Text>\n'
        + '            {/* Rubato: phones pair through Tailscale (mobile/tailscale-edits.mjs). */}\n'
        + '            <Pressable\n'
        + '              accessibilityRole="link"\n'
        + '              onPress={() => void Linking.openURL("https://tailscale.com/download")}\n'
        + '              className="self-start px-4 py-1"\n'
        + '            >\n'
        + '              <Text className="text-sm font-t3-medium text-foreground underline">{gt`Get Tailscale`}</Text>\n'
        + '            </Pressable>\n', 'replace'],
  ],
};
