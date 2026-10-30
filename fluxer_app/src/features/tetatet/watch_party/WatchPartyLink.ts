// SPDX-License-Identifier: AGPL-3.0-or-later

import {MAX_POSITION_SECONDS, VIDEO_ID_PATTERN} from '@app/features/tetatet/watch_party/WatchPartyProtocol';

export interface ParsedYouTubeLink {
	videoId: string;
	startSeconds: number;
}

const MAX_LINK_LENGTH = 2048;
const WATCH_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const EMBED_HOSTS = new Set([...WATCH_HOSTS, 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const PATH_PREFIXES = ['shorts', 'embed', 'live', 'v'];

function parseTime(value: string | null): number {
	if (!value) return 0;
	const text = value.trim().toLowerCase();
	if (/^\d+(\.\d+)?$/.test(text)) return clampStart(Math.floor(Number(text)));
	const match = text.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
	if (!match || text === '') return 0;
	const [, h, m, s] = match;
	return clampStart(Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0));
}

function clampStart(value: number): number {
	if (!Number.isFinite(value) || value < 0) return 0;
	return Math.min(value, MAX_POSITION_SECONDS);
}

function readStart(url: URL): number {
	const fromQuery = url.searchParams.get('t') ?? url.searchParams.get('start');
	if (fromQuery) return parseTime(fromQuery);
	const hash = url.hash.replace(/^#/, '');
	if (hash.startsWith('t=')) return parseTime(hash.slice(2));
	return 0;
}

function validId(value: string | null | undefined): string | null {
	return value && VIDEO_ID_PATTERN.test(value) ? value : null;
}

export function parseYouTubeLink(text: string): ParsedYouTubeLink | null {
	const trimmed = text.trim();
	if (trimmed === '' || trimmed.length > MAX_LINK_LENGTH) return null;
	const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
	if (url.username || url.password || url.port) return null;
	const host = url.hostname.toLowerCase();
	const segments = url.pathname.split('/').filter(Boolean);
	let videoId: string | null = null;
	if (host === 'youtu.be') {
		videoId = segments.length === 1 ? validId(segments[0]) : null;
	} else if (EMBED_HOSTS.has(host)) {
		if (segments.length === 1 && segments[0] === 'watch' && WATCH_HOSTS.has(host)) {
			videoId = validId(url.searchParams.get('v'));
		} else if (segments.length === 2 && PATH_PREFIXES.includes(segments[0])) {
			const allowed = segments[0] === 'embed' || WATCH_HOSTS.has(host);
			videoId = allowed ? validId(segments[1]) : null;
		}
	}
	if (!videoId) return null;
	return {videoId, startSeconds: readStart(url)};
}
