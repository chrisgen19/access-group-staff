"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
	type UpdateLoginAccessInput,
	updateLoginAccessSettings,
} from "@/lib/actions/settings-actions";
import { LOGIN_RESTRICTED_PATH } from "@/lib/auth/login-access";

export interface LoginAccessPanelProps {
	initialBlockAdmin: boolean;
	initialBlockStaff: boolean;
	initialRedirectUrl: string | null;
}

export function LoginAccessPanel({
	initialBlockAdmin,
	initialBlockStaff,
	initialRedirectUrl,
}: LoginAccessPanelProps) {
	const [blockAdmin, setBlockAdmin] = useState(initialBlockAdmin);
	const [blockStaff, setBlockStaff] = useState(initialBlockStaff);
	// `savedUrl` is what is persisted; `urlDraft` is what the field shows. The
	// toggles save the persisted value so a half-typed URL never goes live as a
	// side effect of flipping a switch.
	const [savedUrl, setSavedUrl] = useState(initialRedirectUrl ?? "");
	const [urlDraft, setUrlDraft] = useState(initialRedirectUrl ?? "");
	const [isPending, startTransition] = useTransition();

	function save(draft: UpdateLoginAccessInput, onError?: () => void) {
		startTransition(async () => {
			try {
				const result = await updateLoginAccessSettings(draft);

				if (!result.success) {
					onError?.();
					toast.error(result.error ?? "Failed to update login access");
					return;
				}

				const persisted = result.redirectUrl ?? "";
				setSavedUrl(persisted);
				setUrlDraft(persisted);
				toast.success("Login access updated");
			} catch {
				onError?.();
				toast.error("Failed to update login access");
			}
		});
	}

	function handleBlockAdminChange(next: boolean) {
		setBlockAdmin(next);
		save({ blockAdmin: next, blockStaff, redirectUrl: savedUrl }, () => setBlockAdmin(!next));
	}

	function handleBlockStaffChange(next: boolean) {
		setBlockStaff(next);
		save({ blockAdmin, blockStaff: next, redirectUrl: savedUrl }, () => setBlockStaff(!next));
	}

	function handleSaveUrl() {
		save({ blockAdmin, blockStaff, redirectUrl: urlDraft });
	}

	const urlIsDirty = urlDraft.trim() !== savedUrl;

	return (
		<div className="overflow-hidden rounded-[2rem] border border-gray-200/60 bg-card shadow-[0_2px_20px_-4px_rgba(0,0,0,0.05)] dark:border-white/10">
			<div className="px-5 pt-6 pb-2 sm:px-8 sm:pt-8">
				<h3 className="text-[1.5rem] leading-tight font-medium text-foreground tracking-tight">
					Login Access
				</h3>
				<p className="mt-2 text-sm text-muted-foreground">
					Block a role from signing in, for maintenance or a phased rollout. Blocked users are
					signed out and sent to the redirect URL below; with no URL they see a restricted-access
					page. Super Admins are never blocked.
				</p>
			</div>

			<div className="space-y-4 px-5 py-6 sm:px-8">
				<div className="flex flex-col gap-4 rounded-2xl border border-gray-200 p-4 dark:border-white/10 sm:flex-row sm:items-center sm:justify-between sm:p-5">
					<div className="min-w-0">
						<p className="text-sm font-medium text-foreground">Block Admin login</p>
						<p className="text-xs text-muted-foreground">
							Users with the Admin role cannot access the app while this is on.
						</p>
					</div>
					<Switch
						checked={blockAdmin}
						onCheckedChange={handleBlockAdminChange}
						disabled={isPending}
						aria-label="Block admin login"
					/>
				</div>

				<div className="flex flex-col gap-4 rounded-2xl border border-gray-200 p-4 dark:border-white/10 sm:flex-row sm:items-center sm:justify-between sm:p-5">
					<div className="min-w-0">
						<p className="text-sm font-medium text-foreground">Block non-admin login</p>
						<p className="text-xs text-muted-foreground">
							Everyone below Admin (Staff) cannot access the app while this is on.
						</p>
					</div>
					<Switch
						checked={blockStaff}
						onCheckedChange={handleBlockStaffChange}
						disabled={isPending}
						aria-label="Block non-admin login"
					/>
				</div>

				<div className="flex flex-col gap-4 rounded-2xl border border-gray-200 p-4 dark:border-white/10 sm:flex-row sm:items-center sm:justify-between sm:p-5">
					<div className="min-w-0">
						<p className="text-sm font-medium text-foreground">Redirect URL</p>
						<p className="text-xs text-muted-foreground">
							Full URL (https://...) or a path starting with /. Leave empty to show the built-in{" "}
							<span className="font-mono">{LOGIN_RESTRICTED_PATH}</span> page instead.
						</p>
					</div>

					<div className="flex w-full items-center gap-2 sm:w-auto">
						<Input
							type="text"
							inputMode="url"
							placeholder="https://accessgroup.com.au"
							value={urlDraft}
							onChange={(e) => setUrlDraft(e.target.value)}
							disabled={isPending}
							className="w-full sm:w-72"
						/>
						<Button
							onClick={handleSaveUrl}
							disabled={isPending || !urlIsDirty}
							className="shrink-0"
						>
							{isPending ? "Saving…" : "Save"}
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
