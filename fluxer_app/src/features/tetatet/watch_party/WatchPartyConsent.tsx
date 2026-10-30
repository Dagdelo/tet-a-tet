// SPDX-License-Identifier: AGPL-3.0-or-later

import {ExternalLink} from '@app/features/app/components/shared/ExternalLink';
import RuntimeConfig from '@app/features/app/state/RuntimeConfig';
import {
	WATCH_PARTY_AGREE_DESCRIPTOR,
	WATCH_PARTY_CONSENT_DESCRIPTOR,
	WATCH_PARTY_GOOGLE_PRIVACY_DESCRIPTOR,
	WATCH_PARTY_OUR_PRIVACY_DESCRIPTOR,
	WATCH_PARTY_YOUTUBE_TERMS_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import WatchPartyPrefs from '@app/features/tetatet/watch_party/WatchPartyPrefs';
import {Button} from '@app/features/ui/button/Button';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';

const YOUTUBE_TERMS_URL = 'https://www.youtube.com/t/terms';
const GOOGLE_PRIVACY_URL = 'https://policies.google.com/privacy';

function ourPrivacyUrl(): string | null {
	const snapshot = RuntimeConfig.getSnapshotOrNull();
	if (!snapshot) return null;
	return snapshot.appPublic.legal.privacy_url ?? `${snapshot.marketingEndpoint}/privacy`;
}

export const WatchPartyConsent = observer(() => {
	const {i18n} = useLingui();
	const privacyUrl = ourPrivacyUrl();
	return (
		<div className={styles.consent} data-flx="tetatet.watch-party.watch-party-consent.consent">
			<p className={styles.consentText} data-flx="tetatet.watch-party.watch-party-consent.consent-text">
				{i18n._(WATCH_PARTY_CONSENT_DESCRIPTOR)}
			</p>
			<ul className={styles.consentLinks} data-flx="tetatet.watch-party.watch-party-consent.consent-links">
				<li data-flx="tetatet.watch-party.watch-party-consent.li">
					<ExternalLink href={YOUTUBE_TERMS_URL} data-flx="tetatet.watch-party.watch-party-consent.external-link">
						{i18n._(WATCH_PARTY_YOUTUBE_TERMS_DESCRIPTOR)}
					</ExternalLink>
				</li>
				<li data-flx="tetatet.watch-party.watch-party-consent.li--2">
					<ExternalLink href={GOOGLE_PRIVACY_URL} data-flx="tetatet.watch-party.watch-party-consent.external-link--2">
						{i18n._(WATCH_PARTY_GOOGLE_PRIVACY_DESCRIPTOR)}
					</ExternalLink>
				</li>
				{privacyUrl && (
					<li data-flx="tetatet.watch-party.watch-party-consent.li--3">
						<ExternalLink href={privacyUrl} data-flx="tetatet.watch-party.watch-party-consent.external-link--3">
							{i18n._(WATCH_PARTY_OUR_PRIVACY_DESCRIPTOR)}
						</ExternalLink>
					</li>
				)}
			</ul>
			<div data-flx="tetatet.watch-party.watch-party-consent.div">
				<Button
					small
					onClick={WatchPartyPrefs.agreeToYouTube}
					data-flx="tetatet.watch-party.watch-party-consent.button.agree-to-you-tube"
				>
					{i18n._(WATCH_PARTY_AGREE_DESCRIPTOR)}
				</Button>
			</div>
		</div>
	);
});
