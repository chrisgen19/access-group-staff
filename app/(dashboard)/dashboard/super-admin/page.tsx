import { DashboardPageHeader } from "@/components/shared/dashboard-page-header";
import {
	getActivityLogRetentionDays,
	getOAuthProviderAvailability,
	getOAuthSettings,
} from "@/lib/actions/settings-actions";
import { requireRoleOrRedirect } from "@/lib/auth-utils";
import { getLoginAccessSettings } from "@/lib/settings/login-access";
import { ActivityLogRetentionPanel } from "./_components/activity-log-retention";
import { LeaderboardPreviewPanel } from "./_components/leaderboard-preview";
import { LoginAccessPanel } from "./_components/login-access";
import { OAuthSettingsPanel } from "./_components/oauth-settings";

export default async function SuperAdminPage() {
	await requireRoleOrRedirect("SUPERADMIN");

	const [oauthSettings, providerAvailability, retentionDays, loginAccess] = await Promise.all([
		getOAuthSettings(),
		getOAuthProviderAvailability(),
		getActivityLogRetentionDays(),
		getLoginAccessSettings(),
	]);

	return (
		<div className="mx-auto max-w-7xl space-y-6 sm:space-y-8">
			<DashboardPageHeader
				eyebrow="Administration"
				title="Super Admin"
				description="System-level administration and advanced controls."
			/>

			<OAuthSettingsPanel
				initialSettings={oauthSettings}
				providerAvailability={providerAvailability}
			/>

			<LoginAccessPanel
				initialBlockAdmin={loginAccess.blockAdmin}
				initialBlockStaff={loginAccess.blockStaff}
				initialRedirectUrl={loginAccess.redirectUrl}
			/>

			<ActivityLogRetentionPanel initialDays={retentionDays} />

			<LeaderboardPreviewPanel />
		</div>
	);
}
