import type { Dispatch, SetStateAction } from "react";
import { ChevronDown, Settings2 } from "lucide-react";
import type { ProviderApiProtocol } from "../../../types";

interface Props {
	advancedOpen: boolean;
	setAdvancedOpen: Dispatch<SetStateAction<boolean>>;
	pvDisplayName: string;
	setPvDisplayName: Dispatch<SetStateAction<string>>;
	pvBaseUrl: string;
	setPvBaseUrl: Dispatch<SetStateAction<string>>;
	pvApi: ProviderApiProtocol;
	setPvApi: Dispatch<SetStateAction<ProviderApiProtocol>>;
	headersText: string;
	setHeadersText: Dispatch<SetStateAction<string>>;
	activeIsDraft: boolean;
	activeProviderId: string;
}

export function ProviderAdvancedSettings({
	advancedOpen,
	setAdvancedOpen,
	pvDisplayName,
	setPvDisplayName,
	pvBaseUrl,
	setPvBaseUrl,
	pvApi,
	setPvApi,
	headersText,
	setHeadersText,
	activeIsDraft,
	activeProviderId,
}: Props) {
	return (
		<div className={`pv-advanced-accordion${advancedOpen ? " is-open" : ""}`}>
			<button
				type="button"
				className="pv-advanced-toggle"
				aria-expanded={advancedOpen}
				onClick={() => setAdvancedOpen((v) => !v)}
			>
				<Settings2 size={14} strokeWidth={1.65} aria-hidden="true" />
				<span>高级连接设置（端点 URL / 协议 / 自定义 Header）</span>
				<ChevronDown
					className="pv-advanced-chevron"
					size={14}
					strokeWidth={1.65}
					aria-hidden="true"
				/>
			</button>
			{advancedOpen && (
				<div className="pv-advanced-body">
					<label className="form-field">
						<span>显示名称</span>
						<input
							id="pvDisplayNameInput"
							className="input-control"
							value={pvDisplayName}
							onChange={(e) => setPvDisplayName(e.target.value)}
							placeholder="例如：我的中转 API / 本地 vLLM"
						/>
					</label>
					<label className="form-field">
						<span>Base URL</span>
						<input
							id="pvBaseUrlInput"
							className="input-control"
							value={pvBaseUrl}
							onChange={(e) => setPvBaseUrl(e.target.value)}
							placeholder="https://api.example.com/v1"
							spellCheck={false}
						/>
					</label>
					<label className="form-field">
						<span>API 协议</span>
						<select
							id="pvApiSelect"
							className="select-control"
							value={pvApi}
							onChange={(e) =>
								setPvApi(e.target.value as ProviderApiProtocol)
							}
						>
							<option value="openai-completions">
								OpenAI Completions
							</option>
							<option value="openai-responses">
								OpenAI Responses
							</option>
							<option value="anthropic-messages">
								Anthropic Messages
							</option>
							<option value="google-generative-ai">
								Google Gemini
							</option>
						</select>
					</label>
					<label className="form-field">
						<span>
							自定义请求头（每行一条 Key: Value，可选）
						</span>
						<textarea
							id="pvCustomHeadersInput"
							className="input-control"
							rows={2}
							value={headersText}
							onChange={(e) => setHeadersText(e.target.value)}
							placeholder="X-Custom-Header: value"
						/>
					</label>
					<div className="pv-advanced-foot">
						<span className="mono-sm">
							{activeIsDraft
								? "保存后自动生成供应商 ID（如 custom-xxx）"
								: `供应商 ID：${activeProviderId}`}
						</span>
					</div>
				</div>
			)}
		</div>
	);
}
