// The phone's half of pairing through Tailscale (tailscale-edits.mjs beside apply.mjs): the Add
// environment screen says to put Tailscale on this phone too, links to it, and shows a Tailscale name
// as the address to type instead of a home network one.
export const mobileTailscaleOverlays = [];

export const mobileTailscaleEdits = {
  'apps/mobile/src/features/connection/ConnectionsNewRouteScreen.tsx': [
    ['                placeholder="192.168.1.100:3773"\n',
      '                placeholder="desktop.tail1234.ts.net"\n', 'replace'],
    ['                gt(\n                  "For machines on your local network or tailnet. The machine keeps its own provider credentials.",\n                )}\n            </Text>\n',
      '                gt(\n                  "Install Tailscale on this phone and sign in with the same account as your desktop. Then this phone reaches it from anywhere.",\n                )}\n            </Text>\n'
        + '            {/* Rubato: phones pair through Tailscale (mobile/tailscale-edits.mjs). */}\n'
        + '            <Pressable\n'
        + '              accessibilityRole="link"\n'
        + '              onPress={() => void Linking.openURL("https://tailscale.com/download")}\n'
        + '              className="self-start px-4 py-1"\n'
        + '            >\n'
        + '              <Text className="text-sm font-t3-medium text-foreground underline">{gt("Get Tailscale")}</Text>\n'
        + '            </Pressable>\n', 'replace'],
  ],
};
