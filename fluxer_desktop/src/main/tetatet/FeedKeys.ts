// SPDX-License-Identifier: AGPL-3.0-or-later

// Ed25519 public keys for the signed update feed, raw 32 bytes in base64. tk1 signs today; tk2 is the
// next key. To rotate, ship a release that bakes the next pair, then sign with the new key
// (tetatet/docs/updater.md, section 4.2).
export const FEED_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({
	tk1: '+MqyKHCEk3uNDY9N91mrLPMwl0kKFPS7mdbg2cI8Pjc=',
	tk2: 'hCIpfAXk/EKI0VKDr7tufzKbDhSI8DqKKEUZjtQNm7E=',
});
