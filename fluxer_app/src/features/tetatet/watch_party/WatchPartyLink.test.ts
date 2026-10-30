// SPDX-License-Identifier: AGPL-3.0-or-later

import {parseYouTubeLink} from '@app/features/tetatet/watch_party/WatchPartyLink';
import {describe, expect, it} from 'vitest';

const ID = 'dQw4w9WgXcQ';

describe('parseYouTubeLink', () => {
	it('reads every supported link shape', () => {
		const links = [
			`https://www.youtube.com/watch?v=${ID}`,
			`https://youtube.com/watch?v=${ID}&list=PL123`,
			`https://m.youtube.com/watch?v=${ID}`,
			`https://music.youtube.com/watch?v=${ID}`,
			`http://www.youtube.com/watch?feature=share&v=${ID}`,
			`www.youtube.com/watch?v=${ID}`,
			`youtube.com/watch?v=${ID}`,
			`https://youtu.be/${ID}`,
			`youtu.be/${ID}?si=abc`,
			`https://www.youtube.com/shorts/${ID}`,
			`https://www.youtube.com/embed/${ID}`,
			`https://www.youtube-nocookie.com/embed/${ID}`,
			`https://www.youtube.com/live/${ID}`,
			`https://WWW.YOUTUBE.COM/watch?v=${ID}`,
			`  https://youtu.be/${ID}  `,
		];
		for (const link of links) {
			expect(parseYouTubeLink(link), link).toEqual({videoId: ID, startSeconds: 0});
		}
	});

	it('reads start times', () => {
		expect(parseYouTubeLink(`https://youtu.be/${ID}?t=90`)?.startSeconds).toBe(90);
		expect(parseYouTubeLink(`https://youtu.be/${ID}?t=90s`)?.startSeconds).toBe(90);
		expect(parseYouTubeLink(`https://youtu.be/${ID}?t=1m30s`)?.startSeconds).toBe(90);
		expect(parseYouTubeLink(`https://youtu.be/${ID}?t=1h2m3s`)?.startSeconds).toBe(3723);
		expect(parseYouTubeLink(`https://www.youtube.com/watch?v=${ID}&t=42`)?.startSeconds).toBe(42);
		expect(parseYouTubeLink(`https://www.youtube.com/embed/${ID}?start=15`)?.startSeconds).toBe(15);
		expect(parseYouTubeLink(`https://www.youtube.com/watch?v=${ID}#t=2m`)?.startSeconds).toBe(120);
		expect(parseYouTubeLink(`https://youtu.be/${ID}?t=abc`)?.startSeconds).toBe(0);
		expect(parseYouTubeLink(`https://youtu.be/${ID}?t=-5`)?.startSeconds).toBe(0);
	});

	it('rejects other hosts, schemes and bad ids', () => {
		const links = [
			'',
			'hello',
			`javascript:alert(1)//youtu.be/${ID}`,
			`https://evil.com/watch?v=${ID}`,
			`https://youtube.com.evil.com/watch?v=${ID}`,
			`https://evilyoutube.com/watch?v=${ID}`,
			`https://www.youtube.com/watch?v=${ID.slice(1)}`,
			`https://www.youtube.com/watch?v=${ID}x`,
			`https://youtu.be/${ID}/extra`,
			`https://www.youtube.com/watch`,
			`https://www.youtube.com/channel/${ID}`,
			`https://www.youtube-nocookie.com/watch?v=${ID}`,
			`https://user:pass@youtu.be/${ID}`,
			`https://youtu.be:8443/${ID}`,
			`ftp://youtu.be/${ID}`,
			`data:text/html,youtu.be/${ID}`,
			`https://youtu.be/${'a'.repeat(3000)}`,
		];
		for (const link of links) {
			expect(parseYouTubeLink(link), link).toBeNull();
		}
	});
});
