import { describe, expect, it } from "vitest";
import {
	isLoginBlockedForRole,
	LOGIN_ACCESS_DEFAULTS,
	LOGIN_RESTRICTED_PATH,
	loginRestrictedDestination,
	parseStoredRedirectUrl,
	validateLoginRedirectUrl,
} from "./login-access";

describe("validateLoginRedirectUrl", () => {
	it("treats empty and whitespace input as no redirect", () => {
		expect(validateLoginRedirectUrl("")).toEqual({ valid: true, value: null });
		expect(validateLoginRedirectUrl("   ")).toEqual({ valid: true, value: null });
		expect(validateLoginRedirectUrl(null)).toEqual({ valid: true, value: null });
		expect(validateLoginRedirectUrl(undefined)).toEqual({ valid: true, value: null });
	});

	it("accepts absolute http and https URLs", () => {
		expect(validateLoginRedirectUrl("https://accessgroup.com.au/notice")).toEqual({
			valid: true,
			value: "https://accessgroup.com.au/notice",
		});
		expect(validateLoginRedirectUrl(" http://intranet.local ")).toEqual({
			valid: true,
			value: "http://intranet.local/",
		});
	});

	it("accepts same-origin paths", () => {
		expect(validateLoginRedirectUrl("/maintenance")).toEqual({
			valid: true,
			value: "/maintenance",
		});
	});

	it("rejects non-http protocols", () => {
		expect(validateLoginRedirectUrl("javascript:alert(1)").valid).toBe(false);
		expect(validateLoginRedirectUrl("ftp://example.com").valid).toBe(false);
	});

	it("rejects protocol-relative URLs", () => {
		expect(validateLoginRedirectUrl("//evil.example.com").valid).toBe(false);
	});

	it("rejects paths that would bounce back into the gate", () => {
		expect(validateLoginRedirectUrl("/dashboard").valid).toBe(false);
		expect(validateLoginRedirectUrl("/dashboard/leaderboard").valid).toBe(false);
		expect(validateLoginRedirectUrl("/dashboard?from=block").valid).toBe(false);
	});

	it("allows paths that merely start with the same characters", () => {
		expect(validateLoginRedirectUrl("/dashboards-info").valid).toBe(true);
	});
});

describe("parseStoredRedirectUrl", () => {
	it("returns null for values that no longer validate", () => {
		expect(parseStoredRedirectUrl("javascript:alert(1)")).toBeNull();
		expect(parseStoredRedirectUrl("")).toBeNull();
	});

	it("returns the normalized value for valid entries", () => {
		expect(parseStoredRedirectUrl("/maintenance")).toBe("/maintenance");
	});
});

describe("isLoginBlockedForRole", () => {
	it("never blocks superadmins", () => {
		expect(
			isLoginBlockedForRole("SUPERADMIN", {
				blockAdmin: true,
				blockStaff: true,
				redirectUrl: null,
			}),
		).toBe(false);
	});

	it("blocks admins only when the admin switch is on", () => {
		expect(
			isLoginBlockedForRole("ADMIN", { blockAdmin: true, blockStaff: false, redirectUrl: null }),
		).toBe(true);
		expect(
			isLoginBlockedForRole("ADMIN", { blockAdmin: false, blockStaff: true, redirectUrl: null }),
		).toBe(false);
	});

	it("blocks staff only when the non-admin switch is on", () => {
		expect(
			isLoginBlockedForRole("STAFF", { blockAdmin: false, blockStaff: true, redirectUrl: null }),
		).toBe(true);
		expect(
			isLoginBlockedForRole("STAFF", { blockAdmin: true, blockStaff: false, redirectUrl: null }),
		).toBe(false);
	});

	it("blocks nobody with the defaults", () => {
		expect(isLoginBlockedForRole("ADMIN", LOGIN_ACCESS_DEFAULTS)).toBe(false);
		expect(isLoginBlockedForRole("STAFF", LOGIN_ACCESS_DEFAULTS)).toBe(false);
	});
});

describe("loginRestrictedDestination", () => {
	it("falls back to the restricted page when no URL is configured", () => {
		expect(loginRestrictedDestination(LOGIN_ACCESS_DEFAULTS)).toBe(LOGIN_RESTRICTED_PATH);
	});

	it("uses the configured URL when present", () => {
		expect(
			loginRestrictedDestination({
				blockAdmin: true,
				blockStaff: false,
				redirectUrl: "https://accessgroup.com.au",
			}),
		).toBe("https://accessgroup.com.au");
	});
});
