// SPDX-License-Identifier: AGPL-3.0-or-later

import {TRY_AGAIN_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	fetchGuildPolicy,
	toSoundboardError,
	updateGuildPolicy,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {
	SOUNDBOARD_ALLOW_EXTERNAL_DESCRIPTION_DESCRIPTOR,
	SOUNDBOARD_ALLOW_EXTERNAL_LABEL_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_LOAD_FAILED_DESCRIPTOR,
	SOUNDBOARD_POLICY_ALLOW_PERSONAL_HINT_DESCRIPTOR,
	SOUNDBOARD_POLICY_ALLOW_PERSONAL_LABEL_DESCRIPTOR,
	SOUNDBOARD_POLICY_ALLOW_SUGGESTIONS_HINT_DESCRIPTOR,
	SOUNDBOARD_POLICY_ALLOW_SUGGESTIONS_LABEL_DESCRIPTOR,
	SOUNDBOARD_POLICY_BUSY_DESCRIPTOR,
	SOUNDBOARD_POLICY_CHANNEL_LIMIT_HINT_DESCRIPTOR,
	SOUNDBOARD_POLICY_CHANNEL_LIMIT_LABEL_DESCRIPTOR,
	SOUNDBOARD_POLICY_COOLDOWN_HINT_DESCRIPTOR,
	SOUNDBOARD_POLICY_COOLDOWN_LABEL_DESCRIPTOR,
	SOUNDBOARD_POLICY_HEADING_DESCRIPTOR,
	SOUNDBOARD_POLICY_SAVE_DESCRIPTOR,
	SOUNDBOARD_POLICY_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_POLICY_SAVED_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {
	draftFromPolicy,
	isPolicyDirty,
	type SoundboardPolicyDraft,
	toPolicyUpdate,
	validatePolicyDraft,
} from '@app/features/tetatet/soundboard/settings/SoundboardPolicyFormState';
import styles from '@app/features/tetatet/soundboard/settings/SoundboardSettingsTab.module.css';
import {Button} from '@app/features/ui/button/Button';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Input} from '@app/features/ui/components/form/FormInput';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import {Spinner} from '@app/features/ui/components/Spinner';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useState} from 'react';

const logger = new Logger('SoundboardPolicyForm');

type LoadStatus = 'loading' | 'ready' | 'error';

interface PolicyInputs {
	cooldown: string;
	channelLimit: string;
	allowPersonal: boolean;
	allowExternal: boolean;
	allowSuggestions: boolean;
}

function inputsFromDraft(draft: SoundboardPolicyDraft): PolicyInputs {
	return {
		cooldown: String(draft.cooldown_s),
		channelLimit: String(draft.channel_limit_per_min),
		allowPersonal: draft.allow_personal,
		allowExternal: draft.allow_external,
		allowSuggestions: draft.allow_suggestions,
	};
}

function parseNumber(value: string): number {
	return value.trim() === '' ? Number.NaN : Number(value);
}

function draftFromInputs(inputs: PolicyInputs): SoundboardPolicyDraft {
	return {
		cooldown_s: parseNumber(inputs.cooldown),
		channel_limit_per_min: parseNumber(inputs.channelLimit),
		allow_personal: inputs.allowPersonal,
		allow_external: inputs.allowExternal,
		allow_suggestions: inputs.allowSuggestions,
	};
}

const SoundboardPolicyForm: React.FC<{guildId: string}> = observer(({guildId}) => {
	const {i18n} = useLingui();
	const [status, setStatus] = useState<LoadStatus>('loading');
	const [saved, setSaved] = useState<SoundboardPolicyDraft | null>(null);
	const [inputs, setInputs] = useState<PolicyInputs | null>(null);
	const [saving, setSaving] = useState(false);

	const load = useCallback(async () => {
		setStatus('loading');
		try {
			const policy = await fetchGuildPolicy(guildId);
			const draft = draftFromPolicy(policy);
			setSaved(draft);
			setInputs(inputsFromDraft(draft));
			setStatus('ready');
		} catch (error) {
			logger.warn('Failed to load soundboard policy', {status: toSoundboardError(error).status ?? undefined});
			setStatus('error');
		}
	}, [guildId]);

	useEffect(() => {
		void load();
	}, [load]);

	if (status === 'loading') {
		return (
			<div className={styles.spinnerWrap} data-flx="tetatet.soundboard.settings.policy.loading">
				<Spinner data-flx="tetatet.soundboard.settings.policy.spinner" />
			</div>
		);
	}

	if (status === 'error' || !saved || !inputs) {
		return (
			<div className={styles.state} data-flx="tetatet.soundboard.settings.policy.error">
				<p className={styles.stateText} data-flx="tetatet.soundboard.settings.policy.error-text">
					{i18n._(SOUNDBOARD_COMMUNITY_LOAD_FAILED_DESCRIPTOR)}
				</p>
				<Button
					variant="secondary"
					small
					onClick={() => void load()}
					data-flx="tetatet.soundboard.settings.policy.retry"
				>
					{i18n._(TRY_AGAIN_DESCRIPTOR)}
				</Button>
			</div>
		);
	}

	const draft = draftFromInputs(inputs);
	const errors = validatePolicyDraft(draft);
	const valid = Object.keys(errors).length === 0;
	const dirty = isPolicyDirty(saved, draft);

	const handleSave = async () => {
		if (!valid || !dirty || saving) return;
		setSaving(true);
		try {
			const policy = await updateGuildPolicy(guildId, toPolicyUpdate(saved, draft));
			const next = draftFromPolicy(policy);
			setSaved(next);
			setInputs(inputsFromDraft(next));
			ToastCommands.success(i18n._(SOUNDBOARD_POLICY_SAVED_DESCRIPTOR));
		} catch (error) {
			const {code} = toSoundboardError(error);
			logger.warn('Failed to save soundboard policy', {code: code ?? undefined});
			ToastCommands.error(
				i18n._(
					code === SoundboardErrorCodes.POLICY_BUSY
						? SOUNDBOARD_POLICY_BUSY_DESCRIPTOR
						: SOUNDBOARD_POLICY_SAVE_FAILED_DESCRIPTOR,
				),
			);
		} finally {
			setSaving(false);
		}
	};

	return (
		<div className={styles.section} data-flx="tetatet.soundboard.settings.policy.section">
			<h3 className={styles.heading} data-flx="tetatet.soundboard.settings.policy.heading">
				{i18n._(SOUNDBOARD_POLICY_HEADING_DESCRIPTOR)}
			</h3>
			<div className={styles.form} data-flx="tetatet.soundboard.settings.policy.form">
				<Input
					type="number"
					inputMode="numeric"
					label={i18n._(SOUNDBOARD_POLICY_COOLDOWN_LABEL_DESCRIPTOR)}
					value={inputs.cooldown}
					disabled={saving}
					error={errors.cooldown_s ? i18n._(SOUNDBOARD_POLICY_COOLDOWN_HINT_DESCRIPTOR) : null}
					footer={
						errors.cooldown_s ? undefined : (
							<span data-flx="tetatet.soundboard.settings.policy.cooldown-hint">
								{i18n._(SOUNDBOARD_POLICY_COOLDOWN_HINT_DESCRIPTOR)}
							</span>
						)
					}
					onChange={(event) => setInputs({...inputs, cooldown: event.target.value})}
					data-flx="tetatet.soundboard.settings.policy.cooldown-input"
				/>
				<Input
					type="number"
					inputMode="numeric"
					label={i18n._(SOUNDBOARD_POLICY_CHANNEL_LIMIT_LABEL_DESCRIPTOR)}
					value={inputs.channelLimit}
					disabled={saving}
					error={errors.channel_limit_per_min ? i18n._(SOUNDBOARD_POLICY_CHANNEL_LIMIT_HINT_DESCRIPTOR) : null}
					footer={
						errors.channel_limit_per_min ? undefined : (
							<span data-flx="tetatet.soundboard.settings.policy.channel-limit-hint">
								{i18n._(SOUNDBOARD_POLICY_CHANNEL_LIMIT_HINT_DESCRIPTOR)}
							</span>
						)
					}
					onChange={(event) => setInputs({...inputs, channelLimit: event.target.value})}
					data-flx="tetatet.soundboard.settings.policy.channel-limit-input"
				/>
				<Switch
					label={i18n._(SOUNDBOARD_POLICY_ALLOW_PERSONAL_LABEL_DESCRIPTOR)}
					description={i18n._(SOUNDBOARD_POLICY_ALLOW_PERSONAL_HINT_DESCRIPTOR)}
					value={inputs.allowPersonal}
					disabled={saving}
					onChange={(value) => setInputs({...inputs, allowPersonal: value})}
					data-flx="tetatet.soundboard.settings.policy.allow-personal"
				/>
				<Switch
					label={i18n._(SOUNDBOARD_ALLOW_EXTERNAL_LABEL_DESCRIPTOR)}
					description={i18n._(SOUNDBOARD_ALLOW_EXTERNAL_DESCRIPTION_DESCRIPTOR)}
					value={inputs.allowExternal}
					disabled={saving}
					onChange={(value) => setInputs({...inputs, allowExternal: value})}
					data-flx="tetatet.soundboard.settings.policy.allow-external"
				/>
				<Switch
					label={i18n._(SOUNDBOARD_POLICY_ALLOW_SUGGESTIONS_LABEL_DESCRIPTOR)}
					description={i18n._(SOUNDBOARD_POLICY_ALLOW_SUGGESTIONS_HINT_DESCRIPTOR)}
					value={inputs.allowSuggestions}
					disabled={saving}
					onChange={(value) => setInputs({...inputs, allowSuggestions: value})}
					data-flx="tetatet.soundboard.settings.policy.allow-suggestions"
				/>
				<div className={styles.formActions} data-flx="tetatet.soundboard.settings.policy.actions">
					<Button
						variant="primary"
						disabled={!dirty || !valid}
						submitting={saving}
						onClick={() => void handleSave()}
						data-flx="tetatet.soundboard.settings.policy.save"
					>
						{i18n._(SOUNDBOARD_POLICY_SAVE_DESCRIPTOR)}
					</Button>
				</div>
			</div>
		</div>
	);
});

SoundboardPolicyForm.displayName = 'SoundboardPolicyForm';

export default SoundboardPolicyForm;
