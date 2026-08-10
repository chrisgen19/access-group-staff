import type { Role } from "@/app/generated/prisma/client";

export const LOGIN_BLOCK_ADMIN_KEY = "login_block_admin";
export const LOGIN_BLOCK_STAFF_KEY = "login_block_staff";
export const LOGIN_REDIRECT_URL_KEY = "login_restricted_redirect_url";

export const LOGIN_ACCESS_KEYS = [
	LOGIN_BLOCK_ADMIN_KEY,
	LOGIN_BLOCK_STAFF_KEY,
	LOGIN_REDIRECT_URL_KEY,
];

/** Where blocked users land when no redirect URL is configured. */
export const LOGIN_RESTRICTED_PATH = "/access-restricted";

export interface LoginAccessSettings {
	blockAdmin: boolean;
	blockStaff: boolean;
	/** Null means "show the built-in restricted page instead". */
	redirectUrl: string | null;
}

export const LOGIN_ACCESS_DEFAULTS: LoginAccessSettings = {
	blockAdmin: false,
	blockStaff: false,
	redirectUrl: null,
};

// A relative destination under these prefixes would bounce straight back into
// the gate, so they are rejected at save time rather than producing a loop for
// every blocked user.
const RESERVED_PREFIXES = ["/dashboard"];

export type LoginRedirectValidation =
	| { valid: true; value: string | null }
	| { valid: false; error: string };

/**
 * Accepts an absolute http(s) URL, a same-origin path, or an empty value
 * (meaning "no redirect"). Anything else is rejected with a message suitable
 * for a toast.
 */
export function validateLoginRedirectUrl(raw: string | null | undefined): LoginRedirectValidation {
	const trimmed = (raw ?? "").trim();
	if (trimmed === "") return { valid: true, value: null };

	if (trimmed.startsWith("/")) {
		if (trimmed.startsWith("//")) {
			return { valid: false, error: "Protocol-relative URLs are not allowed" };
		}
		const path = trimmed.split(/[?#]/)[0].toLowerCase();
		if (RESERVED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
			return {
				valid: false,
				error: "Redirect cannot point back into the dashboard",
			};
		}
		return { valid: true, value: trimmed };
	}

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { valid: false, error: "Enter a full URL (https://...) or a path starting with /" };
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { valid: false, error: "Only http and https URLs are allowed" };
	}

	return { valid: true, value: parsed.toString() };
}

/** Read-side counterpart: a stored value that no longer validates is ignored. */
export function parseStoredRedirectUrl(raw: string | null | undefined): string | null {
	const result = validateLoginRedirectUrl(raw);
	return result.valid ? result.value : null;
}

export function isLoginBlockedForRole(role: Role, settings: LoginAccessSettings): boolean {
	// Superadmins are always exempt — blocking them would lock the setting itself
	// away behind the gate it controls.
	if (role === "SUPERADMIN") return false;
	if (role === "ADMIN") return settings.blockAdmin;
	return settings.blockStaff;
}

export function loginRestrictedDestination(settings: LoginAccessSettings): string {
	return settings.redirectUrl ?? LOGIN_RESTRICTED_PATH;
}
