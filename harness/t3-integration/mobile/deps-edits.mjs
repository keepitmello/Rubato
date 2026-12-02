// Packages the Rubato iPhone app adds to T3's apps/mobile: LiveKit for companion calls
// (features/companions) and the config plugins that wire its native side, and
// @bacons/apple-targets for the notification service extension (targets/).
//
// package.json and pnpm-lock.yaml change together: install-gui.sh reinstalls only when
// the lockfile hash changes, and CI installs with --frozen-lockfile. deps-lock.json is
// generated, not written by hand:
//
//   1. add the package to apps/mobile/package.json in a scratch tree (pin + apply.mjs)
//   2. corepack pnpm install --lockfile-only there
//   3. node lock-diff.mjs <base lockfile> <new lockfile> <pin lockfile> > deps-lock.json
//
// livekit-client stays at 2.23.0: 2.24.0 is younger than pnpm-workspace.yaml's
// minimumReleaseAge, and taking it would mean editing that file too.
import { readFileSync } from 'node:fs';

export const depsOverlays = [];

export const depsEdits = {
  'apps/mobile/package.json': [
    ['    "@clerk/expo": "catalog:",\n    "@clerk/expo-native-components": "0.4.8",\n    "@effect/atom-react": "catalog:",',
      '    "@bacons/apple-targets": "5.0.0",\n    "@clerk/expo": "catalog:",\n    "@clerk/expo-native-components": "0.4.8",\n    "@config-plugins/react-native-webrtc": "15.0.2",\n    "@effect/atom-react": "catalog:",', 'replace'],
    ['    "@legendapp/list": "catalog:",\n    "@material/material-color-utilities": "0.3.0",',
      '    "@legendapp/list": "catalog:",\n    "@livekit/react-native": "3.1.0",\n    "@livekit/react-native-expo-plugin": "1.1.0",\n    "@livekit/react-native-webrtc": "150.1.1",\n    "@material/material-color-utilities": "0.3.0",', 'replace'],
    ['    "gt-react-native": "12.0.0-samsara.15",\n    "pele": "catalog:",',
      '    "gt-react-native": "12.0.0-samsara.15",\n    "livekit-client": "2.23.0",\n    "pele": "catalog:",', 'replace'],
  ],
  // T3's build stops on a bundled package with no license file. These are all MIT: the WebRTC
  // config plugin, and @bacons/apple-targets' own dependencies (it runs at prebuild only).
  // @bufbuild/protobuf@1.10.1 is pulled in by @livekit/protocol (upstream only overrides 1.10.0).
  'third-party-licenses.config.json': [
    ['    {\n      "name": "@connectrpc/connect",\n      "version": "1.7.0",',
      '    {\n      "name": "@bufbuild/protobuf",\n      "version": "1.10.1",\n      "generatedNotices": [\n        {\n          "licenseId": "Apache-2.0",\n          "copyrights": ["Copyright 2021-2024 Buf Technologies, Inc."]\n        },\n        {\n          "licenseId": "BSD-3-Clause",\n          "copyrights": ["Copyright 2008 Google Inc. All rights reserved."]\n        }\n      ]\n    },\n    {\n      "name": "@config-plugins/react-native-webrtc",\n      "version": "15.0.2",\n      "license": "MIT",\n      "sourceUrl": "https://github.com/expo/config-plugins/tree/main/packages/react-native-webrtc",\n      "generatedNotice": {\n        "licenseId": "MIT",\n        "copyrights": ["Copyright (c) 650 Industries, Inc. (aka Expo)"]\n      }\n    },\n    {\n      "name": "@bacons/xcode",\n      "version": "1.0.0-alpha.32",\n      "license": "MIT",\n      "sourceUrl": "https://github.com/EvanBacon/xcode",\n      "generatedNotice": {\n        "licenseId": "MIT",\n        "copyrights": ["Copyright (c) Evan Bacon"]\n      }\n    },\n    {\n      "name": "@expo/plist",\n      "version": "0.0.18",\n      "license": "MIT",\n      "sourceUrl": "https://github.com/expo/expo-cli/tree/main/packages/plist",\n      "generatedNotice": {\n        "licenseId": "MIT",\n        "copyrights": ["Copyright (c) 650 Industries, Inc. (aka Expo)"]\n      }\n    },\n    {\n      "name": "@react-native/normalize-colors",\n      "version": "0.79.7",\n      "license": "MIT",\n      "sourceUrl": "https://github.com/facebook/react-native/tree/main/packages/normalize-color",\n      "generatedNotice": {\n        "licenseId": "MIT",\n        "copyrights": ["Copyright (c) Meta Platforms, Inc. and affiliates."]\n      }\n    },\n    {\n      "name": "eastasianwidth",\n      "version": "0.2.0",\n      "license": "MIT",\n      "sourceUrl": "https://github.com/komagata/eastasianwidth",\n      "generatedNotice": {\n        "licenseId": "MIT",\n        "copyrights": ["Copyright (c) 2013 Masaki Komagata"]\n      }\n    },\n    {\n      "name": "@connectrpc/connect",\n      "version": "1.7.0",', 'replace'],
  ],
  'pnpm-lock.yaml': JSON.parse(readFileSync(new URL('./deps-lock.json', import.meta.url), 'utf8')),
};
