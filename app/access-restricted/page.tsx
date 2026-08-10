import { ShieldOff } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessGroupLogo } from "@/components/shared/access-logos";
import { ForceLight } from "@/components/shared/force-light";

export const metadata: Metadata = {
	title: "Access restricted",
};

export default function AccessRestrictedPage() {
	return (
		<div className="flex min-h-screen flex-col items-center justify-center bg-background px-4 py-12">
			<ForceLight />

			<div className="w-full max-w-md rounded-[2rem] border border-gray-200/60 bg-card p-8 text-center shadow-[0_2px_20px_-4px_rgba(0,0,0,0.05)] dark:border-white/10 sm:p-10">
				<div className="mb-8 flex justify-center">
					<AccessGroupLogo color="currentColor" className="h-10 w-auto text-primary" />
				</div>

				<div className="mx-auto mb-6 flex h-14 w-14 items-center justify-center rounded-2xl bg-destructive/10">
					<ShieldOff className="h-6 w-6 text-destructive" aria-hidden="true" />
				</div>

				<h1 className="text-[1.75rem] leading-tight font-medium tracking-tight text-foreground">
					Access is restricted
				</h1>
				<p className="mt-3 text-sm text-muted-foreground">
					Sign-in is currently unavailable for your account type. If you believe this is a mistake,
					please contact your administrator.
				</p>

				<Link
					href="/login"
					className="mt-8 inline-flex w-full justify-center rounded-full bg-primary px-4 py-3.5 text-sm font-medium text-primary-foreground shadow-sm transition-all duration-200 hover:bg-primary/90 hover:shadow-md focus:outline-none focus:ring-4 focus:ring-primary/30"
				>
					Back to sign in
				</Link>
			</div>
		</div>
	);
}
