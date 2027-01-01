import {
	Aperture,
	Bot,
	Brain,
	Cloud,
	HardDrive,
	Plug,
	Route,
	Sparkles,
	Terminal,
} from "lucide-react";
import { CUSTOM_DRAFT_ID } from "./provider-helpers";

export function ProviderBrandGlyph({ providerId, size = 16 }: { providerId: string; size?: number }) {
	const common = { size, strokeWidth: 1.65, "aria-hidden": true } as const;
	switch (providerId) {
		case "opencode-go":
			return <Terminal {...common} />;
		case "deepseek":
		case "deepseek-responses":
			return <Brain {...common} />;
		case "anthropic":
			return <Aperture {...common} />;
		case "openai":
			return <Bot {...common} />;
		case "gemini":
		case "google":
			return <Sparkles {...common} />;
		case "openrouter":
			return <Route {...common} />;
		case "ollama":
			return <HardDrive {...common} />;
		default:
			if (providerId === CUSTOM_DRAFT_ID || providerId.startsWith("custom-")) {
				return <Plug {...common} />;
			}
			return <Cloud {...common} />;
	}
}
