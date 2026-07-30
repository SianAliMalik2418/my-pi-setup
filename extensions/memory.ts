import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const agentDir = join(homedir(), ".pi", "agent");
const memoryPath = join(agentDir, "AGENTS.md");
const setupRepoPath = join(homedir(), "side-projects", "my-pi-setup");
const setupRepoMemoryPath = join(setupRepoPath, "AGENTS.md");
const githubRemoteName = "sian";
const githubRemoteUrl = "https://github.com/SianAliMalik2418/my-pi-setup.git";

function normalizeMemory(input: string) {
	const text = input.trim();
	if (!text) return undefined;
	return text.startsWith("-") ? text : `- ${text}`;
}

function appendMemory(text: string) {
	mkdirSync(dirname(memoryPath), { recursive: true });
	appendFileSync(memoryPath, `\n${text}\n`, "utf8");
	if (existsSync(setupRepoPath)) {
		copyFileSync(memoryPath, setupRepoMemoryPath);
	}
}

async function pushSetupRepo(pi: ExtensionAPI, message: string) {
	if (!existsSync(setupRepoPath)) return "Pi setup repo not found; skipped GitHub push.";

	await pi.exec("git", ["remote", "get-url", githubRemoteName], { cwd: setupRepoPath }).catch(async () => {
		await pi.exec("git", ["remote", "add", githubRemoteName, githubRemoteUrl], { cwd: setupRepoPath });
	});

	await pi.exec("git", ["add", "AGENTS.md"], { cwd: setupRepoPath });
	const diff = await pi.exec("git", ["diff", "--cached", "--quiet"], { cwd: setupRepoPath }).then(
		() => ({ changed: false }),
		() => ({ changed: true })
	);
	if (!diff.changed) return "Memory already synced; no GitHub push needed.";

	await pi.exec("git", ["commit", "-m", message], { cwd: setupRepoPath });
	await pi.exec("git", ["push", githubRemoteName, "HEAD:main"], { cwd: setupRepoPath });
	return "Memory committed and pushed to GitHub.";
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("memory", {
		description: "Append an instruction to global Pi memory and push it to GitHub",
		handler: async (args, ctx) => {
			const memory = normalizeMemory(args ?? "");
			if (!memory) {
				ctx.ui.notify("Usage: /memory <instruction to remember>", "warning");
				return;
			}

			appendMemory(memory);
			ctx.ui.notify("Memory saved locally", "info");

			try {
				const result = await pushSetupRepo(pi, "Add Pi memory instruction");
				ctx.ui.notify(result, "info");
			} catch (error) {
				ctx.ui.notify(
					`Memory saved locally, but GitHub push failed: ${error instanceof Error ? error.message : String(error)}`,
					"error"
				);
			}
		},
	});
}
