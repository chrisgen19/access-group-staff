import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("better-auth/cookies", () => ({
	getCookies: () => ({ sessionToken: { name: "ag.session_token" } }),
}));

vi.mock("@/lib/auth", () => ({
	auth: {
		options: {},
		api: { getSession: vi.fn() },
	},
}));

vi.mock("@/lib/activity-log", () => ({
	extractRequestMeta: vi.fn(() => ({ ipAddress: "1.2.3.4", userAgent: "jest" })),
	logActivity: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
	prisma: {
		user: { findUnique: vi.fn() },
		appSetting: { findMany: vi.fn() },
	},
}));

vi.mock("@/lib/auth/safe-callback", () => ({
	safeCallbackUrl: vi.fn(() => "/dashboard"),
	sanitizeCallbackUrl: vi.fn(() => null),
}));

import { NextRequest } from "next/server";
import type { Role } from "@/app/generated/prisma/client";
import { logActivity } from "@/lib/activity-log";
import { auth } from "@/lib/auth";
import {
	LOGIN_BLOCK_ADMIN_KEY,
	LOGIN_BLOCK_STAFF_KEY,
	LOGIN_REDIRECT_URL_KEY,
} from "@/lib/auth/login-access";
import { prisma } from "@/lib/db";
import { invalidateLoginAccessCache } from "@/lib/settings/login-access";
import { proxy } from "./proxy";

const USER_ID = "user_abc";
const SESSION_COOKIE = "ag.session_token";
const VISIT_COOKIE = "ag.vl";
const BASE = "https://app.example.test";
const FROZEN_NOW = new Date("2026-04-21T12:34:56.000Z");
const FROZEN_DAY = "2026-04-21";

function buildRequest(path: string, cookies: Record<string, string> = {}) {
	const url = new URL(path, BASE);
	const cookieHeader = Object.entries(cookies)
		.map(([k, v]) => `${k}=${v}`)
		.join("; ");
	return new NextRequest(url, {
		headers: cookieHeader ? { cookie: cookieHeader } : {},
	});
}

function mockAuthedSession(role: Role = "STAFF") {
	vi.mocked(auth.api.getSession).mockResolvedValue({
		user: { id: USER_ID },
		session: { id: "sess_1" },
	} as never);
	vi.mocked(prisma.user.findUnique).mockResolvedValue({
		deletedAt: null,
		role,
	} as never);
}

function mockLoginAccess(rows: { key: string; value: string }[] = []) {
	vi.mocked(prisma.appSetting.findMany).mockResolvedValue(rows as never);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers();
	vi.setSystemTime(FROZEN_NOW);
	// The settings cache lives on globalThis, so it survives across test files.
	invalidateLoginAccessCache();
	mockLoginAccess();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe("proxy() USER_VISITED tracking", () => {
	test("unauthenticated /dashboard request redirects and logs nothing", async () => {
		const response = await proxy(buildRequest("/dashboard"));

		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toContain("/login");
		expect(logActivity).not.toHaveBeenCalled();
	});

	test("first authenticated daily visit logs USER_VISITED and sets ag.vl cookie", async () => {
		mockAuthedSession();

		const response = await proxy(buildRequest("/dashboard", { [SESSION_COOKIE]: "opaque" }));

		expect(logActivity).toHaveBeenCalledTimes(1);
		expect(logActivity).toHaveBeenCalledWith(
			expect.objectContaining({ action: "USER_VISITED", actorId: USER_ID }),
		);
		const setCookie = response.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain(`${VISIT_COOKIE}=${USER_ID}%3A${FROZEN_DAY}`);
		expect(setCookie.toLowerCase()).toContain("httponly");
	});

	test("same-day repeat visit with matching ag.vl cookie does not log or re-set cookie", async () => {
		mockAuthedSession();

		const response = await proxy(
			buildRequest("/dashboard/cards", {
				[SESSION_COOKIE]: "opaque",
				[VISIT_COOKIE]: `${USER_ID}:${FROZEN_DAY}`,
			}),
		);

		expect(logActivity).not.toHaveBeenCalled();
		expect(response.headers.get("set-cookie") ?? "").not.toContain(VISIT_COOKIE);
	});

	test("ag.vl cookie from a prior day re-triggers a USER_VISITED log", async () => {
		mockAuthedSession();

		const response = await proxy(
			buildRequest("/dashboard", {
				[SESSION_COOKIE]: "opaque",
				[VISIT_COOKIE]: `${USER_ID}:1999-01-01`,
			}),
		);

		expect(logActivity).toHaveBeenCalledTimes(1);
		expect(logActivity).toHaveBeenCalledWith(
			expect.objectContaining({ action: "USER_VISITED", actorId: USER_ID }),
		);
		expect(response.headers.get("set-cookie") ?? "").toContain(
			`${VISIT_COOKIE}=${USER_ID}%3A${FROZEN_DAY}`,
		);
	});

	test("ag.vl cookie scoped to a different user still logs for the current user", async () => {
		mockAuthedSession();

		const response = await proxy(
			buildRequest("/dashboard", {
				[SESSION_COOKIE]: "opaque",
				[VISIT_COOKIE]: `other_user:${FROZEN_DAY}`,
			}),
		);

		expect(logActivity).toHaveBeenCalledTimes(1);
		expect(logActivity).toHaveBeenCalledWith(
			expect.objectContaining({ action: "USER_VISITED", actorId: USER_ID }),
		);
		expect(response.headers.get("set-cookie") ?? "").toContain(
			`${VISIT_COOKIE}=${USER_ID}%3A${FROZEN_DAY}`,
		);
	});

	test("cookie is flagged Secure in production", async () => {
		vi.stubEnv("NODE_ENV", "production");
		mockAuthedSession();

		const response = await proxy(buildRequest("/dashboard", { [SESSION_COOKIE]: "opaque" }));

		const setCookie = response.headers.get("set-cookie") ?? "";
		expect(setCookie.toLowerCase()).toContain("secure");
	});
});

describe("proxy() login access restrictions", () => {
	test("blocked staff without a redirect URL lands on the restricted page", async () => {
		mockAuthedSession("STAFF");
		mockLoginAccess([{ key: LOGIN_BLOCK_STAFF_KEY, value: "true" }]);

		const response = await proxy(buildRequest("/dashboard", { [SESSION_COOKIE]: "opaque" }));

		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toBe(`${BASE}/access-restricted`);
		expect(response.headers.get("set-cookie") ?? "").toContain(`${SESSION_COOKIE}=;`);
		expect(logActivity).not.toHaveBeenCalled();
	});

	test("blocked admin is sent to the configured redirect URL", async () => {
		mockAuthedSession("ADMIN");
		mockLoginAccess([
			{ key: LOGIN_BLOCK_ADMIN_KEY, value: "true" },
			{ key: LOGIN_REDIRECT_URL_KEY, value: "https://accessgroup.com.au/notice" },
		]);

		const response = await proxy(buildRequest("/dashboard", { [SESSION_COOKIE]: "opaque" }));

		expect(response.status).toBe(307);
		expect(response.headers.get("location")).toBe("https://accessgroup.com.au/notice");
	});

	test("an unsafe stored redirect URL falls back to the restricted page", async () => {
		mockAuthedSession("STAFF");
		mockLoginAccess([
			{ key: LOGIN_BLOCK_STAFF_KEY, value: "true" },
			{ key: LOGIN_REDIRECT_URL_KEY, value: "javascript:alert(1)" },
		]);

		const response = await proxy(buildRequest("/dashboard", { [SESSION_COOKIE]: "opaque" }));

		expect(response.headers.get("location")).toBe(`${BASE}/access-restricted`);
	});

	test("staff still pass through when only admins are blocked", async () => {
		mockAuthedSession("STAFF");
		mockLoginAccess([{ key: LOGIN_BLOCK_ADMIN_KEY, value: "true" }]);

		const response = await proxy(buildRequest("/dashboard", { [SESSION_COOKIE]: "opaque" }));

		expect(response.status).toBe(200);
	});

	test("superadmins are never blocked", async () => {
		mockAuthedSession("SUPERADMIN");
		mockLoginAccess([
			{ key: LOGIN_BLOCK_ADMIN_KEY, value: "true" },
			{ key: LOGIN_BLOCK_STAFF_KEY, value: "true" },
			{ key: LOGIN_REDIRECT_URL_KEY, value: "https://accessgroup.com.au/notice" },
		]);

		const response = await proxy(buildRequest("/dashboard", { [SESSION_COOKIE]: "opaque" }));

		expect(response.status).toBe(200);
	});
});
