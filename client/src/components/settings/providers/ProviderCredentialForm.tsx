import type * as React from "react";
import type { Dispatch, SetStateAction } from "react";
import {
	CircleCheck,
	CircleX,
	Eye,
	EyeOff,
	Gauge,
	KeyRound,
	LoaderCircle,
	RefreshCw,
	WandSparkles,
} from "lucide-react";
import type { ProviderSummary } from "../../../types";
import { providerStatusText } from "./provider-helpers";
import type { ProbeResultView, ProviderStatusInfo } from "./provider-helpers";

interface Props {
	activeProvider: ProviderSummary;
	activeProviderStatus: ProviderStatusInfo | null;
	activeProbe?: ProbeResultView;
	activeFetchNote?: string;
	activeIsDraft: boolean;
	pvKey: string;
	setPvKey: Dispatch<SetStateAction<string>>;
	setKeyEdited: Dispatch<SetStateAction<boolean>>;
	revealKey: boolean;
	onToggleRevealKey: () => void | Promise<void>;
	savingPv: boolean;
	testingProviderId: string | null;
	pvBaseUrl: string;
	probeMetaParts: string[];
	onSubmit: (e: React.FormEvent<HTMLFormElement>) => void | Promise<void>;
	onTestProvider: (p: ProviderSummary) => void | Promise<void>;
}

export function ProviderCredentialForm({
	activeProvider,
	activeProviderStatus,
	activeProbe,
	activeFetchNote,
	activeIsDraft,
	pvKey,
	setPvKey,
	setKeyEdited,
	revealKey,
	onToggleRevealKey,
	savingPv,
	testingProviderId,
	pvBaseUrl,
	probeMetaParts,
	onSubmit,
	onTestProvider,
}: Props) {
	return (
		<form
			className="pv-cred-block"
			id="providerCredentialsCard"
			onSubmit={onSubmit}
		>
			<div className="pv-cred-head">
				<div style={{ minWidth: 0, flex: 1 }}>
					<div className="pv-cred-title">
						<KeyRound size={13} strokeWidth={1.65} aria-hidden="true" />
						<span>连接凭证</span>
					</div>
					<div className="pv-cred-desc">
						{activeProvider.hint ||
							(activeProvider.authType === "none"
								? "本地服务免 API Key，保存后即可探测连通并拉取模型。"
								: "粘贴 API Key 后点击「保存并拉取模型」，一步完成保存、测速、拉取远端模型与启用推荐模型。")}
					</div>
				</div>
				{activeProviderStatus && (
					<span
						className={`pv-status-badge is-${activeProviderStatus.kind}`}
						title={activeProviderStatus.title}
						data-provider-status={activeProviderStatus.kind}
					>
						{providerStatusText(activeProviderStatus)}
					</span>
				)}
			</div>

			<label className="form-field">
				<span>
					API Key
					{activeProvider.authType === "none"
						? "（本地免密服务，可留空）"
						: ""}
				</span>
				<div className="pv-key-row">
					<input
						id="pvApiKeyInput"
						type={revealKey ? "text" : "password"}
						className="input-control"
						value={pvKey}
						onChange={(e) => {
							setPvKey(e.target.value);
							setKeyEdited(true);
						}}
						placeholder={
							activeProvider.hasKey
								? `${
										activeProvider.maskedKey || "********"
									}（已保存，留空保持不变）`
								: activeProvider.authType === "none"
									? "本地部署可留空"
									: "粘贴 API Key..."
						}
						autoComplete="new-password"
						spellCheck={false}
					/>
					<button
						type="button"
						id="btnRevealProviderKey"
						className="btn-icon"
						onClick={() => {
							void onToggleRevealKey();
						}}
						title={revealKey ? "隐藏密钥" : "显示当前密钥"}
						aria-label={revealKey ? "隐藏密钥" : "显示当前密钥"}
					>
						{revealKey ? (
							<EyeOff size={16} strokeWidth={1.65} aria-hidden="true" />
						) : (
							<Eye size={16} strokeWidth={1.65} aria-hidden="true" />
						)}
					</button>
				</div>
			</label>

			<div className="pv-cred-actions">
				<button
					type="submit"
					id="btnSaveProvider"
					className="btn-primary btn-sm"
					disabled={savingPv}
				>
					{savingPv ? (
						<LoaderCircle
							className="pv-spin"
							size={14}
							strokeWidth={1.65}
							aria-hidden="true"
						/>
					) : (
						<WandSparkles
							size={14}
							strokeWidth={1.65}
							aria-hidden="true"
						/>
					)}
					<span>{savingPv ? "保存并拉取模型中..." : "保存并拉取模型"}</span>
				</button>
				<button
					type="button"
					id="btnTestProvider"
					className="btn-secondary btn-sm"
					disabled={testingProviderId !== null || (!activeIsDraft && !pvBaseUrl.trim())}
					onClick={() => {
						void onTestProvider(activeProvider);
					}}
				>
					{testingProviderId === activeProvider.id ? (
						<LoaderCircle
							className="pv-spin"
							size={14}
							strokeWidth={1.65}
							aria-hidden="true"
						/>
					) : (
						<Gauge size={14} strokeWidth={1.65} aria-hidden="true" />
					)}
					<span>{testingProviderId === activeProvider.id ? "测速中..." : "仅测速"}</span>
				</button>
			</div>

			{activeProbe && (
				<div
					id="providerTestBadge"
					className={`pv-probe-banner ${activeProbe.ok ? "ok" : "error"}`}
					role="status"
					title={activeProbe.effectiveBaseUrl || undefined}
					data-effective-url={activeProbe.effectiveBaseUrl || undefined}
				>
					<span className="pv-probe-banner-icon">
						{activeProbe.ok ? (
							<CircleCheck size={15} strokeWidth={1.65} aria-hidden="true" />
						) : (
							<CircleX size={15} strokeWidth={1.65} aria-hidden="true" />
						)}
					</span>
					<span className="pv-probe-banner-text">
						{activeProbe.ok
							? `连接成功 · ${activeProbe.latencyMs}ms${
									activeProbe.skipped ? `（${activeProbe.skipped}）` : ""
								}`
							: activeProbe.actionableHint ||
								activeProbe.error ||
								"连接失败，请检查配置"}
						{!activeProbe.ok &&
							activeProbe.error &&
							activeProbe.actionableHint &&
							activeProbe.error !== activeProbe.actionableHint && (
								<span style={{ opacity: 0.72 }}>
									{" "}
									（{activeProbe.error}）
								</span>
							)}
					</span>
					{probeMetaParts.length > 0 && (
						<span className="pv-probe-banner-meta">
							{probeMetaParts.join(" · ")}
						</span>
					)}
				</div>
			)}
			{activeFetchNote && (
				<div className="pv-fetch-note" id="providerFetchNote">
					<RefreshCw size={12} strokeWidth={1.65} aria-hidden="true" />
					<span>{activeFetchNote}</span>
				</div>
			)}
		</form>
	);
}
