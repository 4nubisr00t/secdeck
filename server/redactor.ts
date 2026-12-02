// Secret, PII, and credential redactor backed by OpenHanako modules.
import { redactSecretsFromText } from "../hanako/lib/secret-fingerprint.js";
import { scrubPII } from "../hanako/lib/pii-guard.js";
import {
	formatLogArgs,
	redactLogLabel,
	redactLogText,
	redactLogValue,
} from "../hanako/shared/log-redactor.js";

export { formatLogArgs, redactLogLabel, redactLogText, redactLogValue, scrubPII };

const EXTRA_PEM_RULE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const EXTRA_HEADER_RULE = /((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi;

export function redactSecrets(input: string, knownSecrets: string[] = []): string {
	let out = redactSecretsFromText(input, knownSecrets);
	out = String(scrubPII(out).cleaned ?? out);
	out = out.replace(EXTRA_PEM_RULE, "[REDACTED_PRIVATE_KEY]");
	out = out.replace(EXTRA_HEADER_RULE, "$1[REDACTED_COOKIE]");
	return out;
}
