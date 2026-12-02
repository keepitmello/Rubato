#!/usr/bin/env node
// Fetches active App Store Distribution provisioning profiles via the App Store Connect API,
// installs them for Xcode, and optionally patches a generated Xcode project.pbxproj for Manual
// Apple Distribution signing so CI archives never mint Apple Development certificates.
import { createSign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ASC_API_BASE = 'https://api.appstoreconnect.apple.com/v1';
export const DEFAULT_BUNDLE_IDS = [
  'com.keepitmello.rubato',
  'com.keepitmello.rubato.NotificationService',
  'com.keepitmello.rubato.widgets',
];

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function createAscJwt({ keyId, issuerId, privateKeyPem, nowSeconds = Math.floor(Date.now() / 1000) }) {
  const header = base64Url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iss: issuerId,
      iat: nowSeconds,
      exp: nowSeconds + 600,
      aud: 'appstoreconnect-v1',
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign({ key: privateKeyPem, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${base64Url(signature)}`;
}

async function ascRequest(token, endpoint, { method = 'GET', body } = {}) {
  const res = await fetch(`${ASC_API_BASE}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`App Store Connect API ${method} ${endpoint} failed (${res.status}): ${text.slice(0, 600)}`);
  }
  return text ? JSON.parse(text) : {};
}

/** Picks the active App Store profile with the latest expiration date per requested bundle ID. */
export function selectActiveProfilesByBundleId(profilesResponse, bundleIds) {
  const wanted = new Set(bundleIds);
  const bundleIdByResourceId = new Map();
  for (const item of profilesResponse.included ?? []) {
    if (item?.type === 'bundleIds' && typeof item.id === 'string' && typeof item.attributes?.identifier === 'string') {
      bundleIdByResourceId.set(item.id, item.attributes.identifier);
    }
  }

  const chosen = new Map();
  for (const profile of profilesResponse.data ?? []) {
    if (profile?.attributes?.profileState !== 'ACTIVE') continue;
    if (profile?.attributes?.profileType !== 'IOS_APP_STORE') continue;
    const bidRelId = profile?.relationships?.bundleId?.data?.id;
    const identifier = bidRelId ? bundleIdByResourceId.get(bidRelId) : undefined;
    if (!identifier || !wanted.has(identifier)) continue;
    const exp = Date.parse(profile.attributes.expirationDate ?? '') || 0;
    const prev = chosen.get(identifier);
    if (!prev || exp > prev.expirationMs) {
      chosen.set(identifier, {
        bundleId: identifier,
        id: profile.id,
        uuid: profile.attributes.uuid,
        name: profile.attributes.name,
        profileContent: profile.attributes.profileContent,
        expirationMs: exp,
      });
    }
  }
  return chosen;
}

async function createMissingAppStoreProfile(token, bundleId, distributionCertId) {
  const bundleRes = await ascRequest(
    token,
    `/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=20`,
  );
  const bundleResource = (bundleRes.data ?? []).find((b) => b?.attributes?.identifier === bundleId);
  if (!bundleResource) {
    throw new Error(`Bundle ID ${bundleId} was not found in App Store Connect`);
  }
  const created = await ascRequest(token, '/profiles', {
    method: 'POST',
    body: {
      data: {
        type: 'profiles',
        attributes: {
          name: `Rubato CI AppStore ${bundleId}`,
          profileType: 'IOS_APP_STORE',
        },
        relationships: {
          bundleId: { data: { type: 'bundleIds', id: bundleResource.id } },
          certificates: { data: [{ type: 'certificates', id: distributionCertId }] },
        },
      },
    },
  });
  const attrs = created.data?.attributes ?? {};
  return {
    bundleId,
    id: created.data?.id,
    uuid: attrs.uuid,
    name: attrs.name,
    profileContent: attrs.profileContent,
    expirationMs: Date.parse(attrs.expirationDate ?? '') || 0,
  };
}

async function findDistributionCertificateId(token) {
  const certRes = await ascRequest(
    token,
    '/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=50',
  );
  const now = Date.now();
  const valid = (certRes.data ?? [])
    .filter((c) => {
      const exp = Date.parse(c?.attributes?.expirationDate ?? '') || 0;
      return exp > now;
    })
    .sort((a, b) => (Date.parse(b.attributes.expirationDate) || 0) - (Date.parse(a.attributes.expirationDate) || 0));
  if (valid.length === 0) {
    throw new Error('No active Apple Distribution certificate found in App Store Connect');
  }
  return valid[0].id;
}

/**
 * Patches Xcode project.pbxproj so targets matching the given bundle IDs use Manual
 * Apple Distribution signing with their fetched App Store provisioning profiles, leaving
 * Pods and unrelated targets untouched.
 */
export function patchPbxprojManualSigning(pbxprojText, profilesByBundleId, teamId) {
  const quoteIfNeeded = (val) => (/^[A-Za-z0-9_.$]+$/.test(val) ? val : JSON.stringify(val));
  const upsertSetting = (block, key, value) => {
    const formattedKey = /^[A-Za-z0-9_]+$/.test(key) ? key : JSON.stringify(key);
    const line = `\t\t\t\t${formattedKey} = ${quoteIfNeeded(value)};`;
    const escapedKey = formattedKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^([ \\t]*)${escapedKey}\\s*=\\s*[^;]*;`, 'm');
    if (re.test(block)) {
      return block.replace(re, `$1${formattedKey} = ${quoteIfNeeded(value)};`);
    }
    return block.replace(/(\s*)\};$/, `\n${line}$1};`);
  };

  let patchedCount = 0;
  let next = pbxprojText.replace(/buildSettings\s*=\s*\{[\s\S]*?\};/g, (block) => {
    const match = /PRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([^";\s]+)"?\s*;/.exec(block);
    if (!match) return block;
    const bundleId = match[1];
    const profile = profilesByBundleId.get(bundleId);
    if (!profile) return block;
    patchedCount += 1;
    let updated = block;
    updated = upsertSetting(updated, 'CODE_SIGN_STYLE', 'Manual');
    updated = upsertSetting(updated, 'DEVELOPMENT_TEAM', teamId);
    updated = upsertSetting(updated, 'CODE_SIGN_IDENTITY', 'Apple Distribution');
    updated = upsertSetting(updated, 'CODE_SIGN_IDENTITY[sdk=iphoneos*]', 'Apple Distribution');
    updated = upsertSetting(updated, 'PROVISIONING_PROFILE_SPECIFIER', profile.name);
    return updated;
  });

  // Flip TargetAttributes ProvisioningStyle = Automatic to Manual when present.
  next = next.replace(/ProvisioningStyle\s*=\s*Automatic;/g, 'ProvisioningStyle = Manual;');
  return { text: next, patchedCount };
}

export function installProfileFiles(profilesByBundleId, homeDir = os.homedir()) {
  const dirs = [
    path.join(homeDir, 'Library', 'MobileDevice', 'Provisioning Profiles'),
    path.join(homeDir, 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles'),
  ];
  for (const dir of dirs) mkdirSync(dir, { recursive: true });

  for (const profile of profilesByBundleId.values()) {
    const buf = Buffer.from(profile.profileContent, 'base64');
    for (const dir of dirs) {
      writeFileSync(path.join(dir, `${profile.uuid}.mobileprovision`), buf);
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      pbxproj: { type: 'string' },
      'team-id': { type: 'string', default: '5WGZKZGPQS' },
      'bundle-ids': { type: 'string' },
      out: { type: 'string' },
    },
  });

  const keyId = process.env.ASC_KEY_ID;
  const issuerId = process.env.ASC_ISSUER_ID;
  const rawKeyPath = process.env.ASC_KEY_PATH;
  if (!keyId || !issuerId || !rawKeyPath) {
    throw new Error('ASC_KEY_ID, ASC_ISSUER_ID, and ASC_KEY_PATH must be set');
  }
  const keyPath = rawKeyPath.startsWith('~/') ? path.join(os.homedir(), rawKeyPath.slice(2)) : rawKeyPath;
  const privateKeyPem = readFileSync(keyPath, 'utf8');
  const token = createAscJwt({ keyId, issuerId, privateKeyPem });

  const bundleIds = values['bundle-ids']
    ? values['bundle-ids'].split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_BUNDLE_IDS;

  const profilesRes = await ascRequest(
    token,
    '/profiles?filter[profileType]=IOS_APP_STORE&filter[profileState]=ACTIVE&include=bundleId&limit=200',
  );
  const chosen = selectActiveProfilesByBundleId(profilesRes, bundleIds);

  const missing = bundleIds.filter((id) => !chosen.has(id));
  if (missing.length > 0) {
    const distCertId = await findDistributionCertificateId(token);
    for (const bundleId of missing) {
      const created = await createMissingAppStoreProfile(token, bundleId, distCertId);
      chosen.set(bundleId, created);
      process.stderr.write(`[fetch-ios-profiles] created missing IOS_APP_STORE profile for ${bundleId}: ${created.name}\n`);
    }
  }

  installProfileFiles(chosen);

  if (values.pbxproj && existsSync(values.pbxproj)) {
    const original = readFileSync(values.pbxproj, 'utf8');
    const { text, patchedCount } = patchPbxprojManualSigning(original, chosen, values['team-id']);
    writeFileSync(values.pbxproj, text, 'utf8');
    process.stderr.write(`[fetch-ios-profiles] patched ${patchedCount} buildSettings blocks in ${values.pbxproj}\n`);
  }

  const summary = Object.fromEntries(
    [...chosen.entries()].map(([bundleId, p]) => [bundleId, { uuid: p.uuid, name: p.name }]),
  );
  const json = JSON.stringify(summary, null, 2);
  if (values.out) {
    writeFileSync(values.out, `${json}\n`, 'utf8');
  } else {
    process.stdout.write(`${json}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
