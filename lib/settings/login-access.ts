import {
	LOGIN_ACCESS_KEYS,
	LOGIN_BLOCK_ADMIN_KEY,
	LOGIN_BLOCK_STAFF_KEY,
	LOGIN_REDIRECT_URL_KEY,
	type LoginAccessSettings,
	parseStoredRedirectUrl,
} from "@/lib/auth/login-access";
import {
	getOrCreateGlobalEntry,
	invalidateEntry,
	readThroughCache,
} from "@/lib/cache/settings-cache";
import { prisma } from "@/lib/db";

// Kept out of settings-actions.ts on purpose: proxy.ts reads this on every
// dashboard request, and importing a "use server" module there would pull the
// whole Server Action bundle into the proxy.
const CACHE_TTL_MS = 30_000;

const loginAccessCache = getOrCreateGlobalEntry<LoginAccessSettings>(
	"accessGroupStaff.settings.loginAccess",
);

export async function getLoginAccessSettings(): Promise<LoginAccessSettings> {
	return readThroughCache(loginAccessCache, CACHE_TTL_MS, async () => {
		const rows = await prisma.appSetting.findMany({
			where: { key: { in: LOGIN_ACCESS_KEYS } },
		});
		const map = new Map(rows.map((row) => [row.key, row.value]));

		// Absent rows mean "not blocked", so existing installs keep working.
		return {
			blockAdmin: map.get(LOGIN_BLOCK_ADMIN_KEY) === "true",
			blockStaff: map.get(LOGIN_BLOCK_STAFF_KEY) === "true",
			redirectUrl: parseStoredRedirectUrl(map.get(LOGIN_REDIRECT_URL_KEY)),
		};
	});
}

export function invalidateLoginAccessCache(): void {
	invalidateEntry(loginAccessCache);
}
