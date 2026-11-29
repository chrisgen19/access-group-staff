import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const rules = readFileSync(".dockerignore", "utf8")
	.split("\n")
	.map((line) => line.trim())
	.filter((line) => line.length > 0 && !line.startsWith("#"));

describe(".dockerignore", () => {
	test("keeps env files out of the build context", () => {
		expect(rules).toContain(".env");
		expect(rules).toContain(".env.*");
	});

	test("excludes env files in subdirectories too, not just the context root", () => {
		// `.env` is root-anchored, so a `prisma/.env` holding DATABASE_URL would otherwise
		// reach the build stage through `COPY . .`.
		expect(rules).toContain("**/.env");
		expect(rules).toContain("**/.env.*");
	});

	test("re-includes only .env.example, never .env itself", () => {
		const negations = rules.filter((rule) => rule.startsWith("!"));
		expect(negations).toContain("!.env.example");
		expect(negations).not.toContain("!.env");
		expect(negations.filter((rule) => rule.startsWith("!.env"))).toEqual(["!.env.example"]);
	});

	test("excludes node_modules at any depth", () => {
		expect(rules).toContain("**/node_modules");
	});

	test("excludes build and test output", () => {
		for (const rule of [".next", ".git", "test-results", "playwright-report", ".playwright-mcp"]) {
			expect(rules).toContain(rule);
		}
	});
});
