/**
 * Minimal Dockerfile reader for the build guards in `scripts/dockerfile.test.ts`.
 *
 * It exists so those guards are allowlists over parsed instructions rather than greps over raw
 * text: a lowercase `arg`, a `\` line continuation or a `FROM --platform=...` flag must not be
 * able to hide a build argument that would pull a secret into a shipped layer.
 */

export type DockerInstruction = { keyword: string; value: string };

export type DockerStage = {
	name: string;
	from: string | null;
	instructions: DockerInstruction[];
};

const PREAMBLE = "<preamble>";

/** Joins `\` continuations, drops comments and blanks, and returns one entry per instruction. */
function logicalLines(text: string): string[] {
	const joined: string[] = [];
	let pending = "";

	for (const raw of text.split("\n")) {
		const line = raw.trim();
		// Docker strips comment and blank lines before joining a continuation, so these must be
		// skipped even mid-continuation. Skipping them only when nothing is pending let
		// `ARG DATABASE_URL \` + a blank line + `GOOGLE_CLIENT_SECRET` read as one allowed ARG
		// plus a junk instruction, while Docker read it as two build args and wrote both values
		// into the image history.
		if (line === "" || line.startsWith("#")) continue;

		if (line.endsWith("\\")) {
			pending += `${line.slice(0, -1).trim()} `;
			continue;
		}

		joined.push(`${pending}${line}`.trim());
		pending = "";
	}

	if (pending !== "") joined.push(pending.trim());
	return joined.filter((line) => line !== "");
}

/** Reads the image and `AS` alias from a FROM value, ignoring any `--flag=value` prefixes. */
function readFrom(value: string): { image: string; alias: string | null } {
	const words = value.split(/\s+/).filter((word) => !word.startsWith("--"));
	const asIndex = words.findIndex((word) => word.toUpperCase() === "AS");
	const image = words[0] ?? "";
	const alias = asIndex === -1 ? null : (words[asIndex + 1] ?? null);
	return { image, alias };
}

export function parseDockerfile(text: string): DockerStage[] {
	const stages: DockerStage[] = [];
	let current: DockerStage = { name: PREAMBLE, from: null, instructions: [] };
	let stageIndex = 0;

	for (const line of logicalLines(text)) {
		const match = line.match(/^(\S+)\s*(.*)$/);
		if (!match) continue;

		const keyword = match[1].toUpperCase();
		const value = match[2].trim();

		if (keyword === "FROM") {
			if (current.name !== PREAMBLE || current.instructions.length > 0) stages.push(current);
			const { image, alias } = readFrom(value);
			current = { name: alias ?? `<stage-${stageIndex}>`, from: image, instructions: [] };
			stageIndex += 1;
			continue;
		}

		current.instructions.push({ keyword, value });
	}

	stages.push(current);
	return stages;
}

/**
 * Every build argument name declared, optionally narrowed to one stage.
 *
 * Docker's `ARG` takes several names on one line (`ARG <name>[=<default>] [<name>[=<default>]]...`),
 * so reading only up to the first `=` would miss a second name riding on an allowed one: a live
 * build argument Coolify would fill with a real secret. Both the names and the stage matter: an
 * allowed name declared in a stage the runtime image is built from still reaches a shipped layer.
 */
export function declaredArgs(stages: DockerStage[], stageName?: string): string[] {
	return stages
		.filter((stage) => stageName === undefined || stage.name === stageName)
		.flatMap((stage) => stage.instructions)
		.filter((instruction) => instruction.keyword === "ARG")
		.flatMap((instruction) => instruction.value.split(/\s+/))
		.map((name) => name.split("=")[0].trim())
		.filter((name) => name !== "");
}

/**
 * The target stage and every stage it is built `FROM`, nearest last.
 *
 * A `FROM` naming something that is not a stage is an external image, so the chain ends there.
 * Only a missing *target* throws: a guard asking for a stage that does not exist would otherwise
 * assert against an empty array and pass silently.
 */
export function stageChain(stages: DockerStage[], target: string): DockerStage[] {
	// Docker resolves stage names case-insensitively: `FROM node:24 AS BASE` builds (it only warns
	// StageNameCasing) and a later `FROM base` resolves to it. Matching case-sensitively here would
	// silently drop that stage from the chain, and with it any ARG the chain guard should inspect.
	const byName = new Map(stages.map((stage) => [stage.name.toLowerCase(), stage]));
	const start = byName.get(target.toLowerCase());
	if (!start) throw new Error(`Dockerfile stage not found: ${target}`);

	const chain: DockerStage[] = [];
	const seen = new Set<string>();
	let stage: DockerStage | undefined = start;

	while (stage && !seen.has(stage.name.toLowerCase())) {
		seen.add(stage.name.toLowerCase());
		chain.unshift(stage);
		stage = stage.from ? byName.get(stage.from.toLowerCase()) : undefined;
	}

	return chain;
}
