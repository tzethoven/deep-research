/**
 * Strategy-agnostic formatting helpers used by `ui/render.ts` and per-strategy
 * renderers under `strategies/{name}/renderer.ts`.
 */

import * as os from "node:os";
import * as path from "node:path";

export function shortenPath(p: string | undefined): string {
	if (!p) return "";
	const home = os.homedir();
	if (p.startsWith(home)) return `~${p.slice(home.length)}`;
	const rel = path.relative(process.cwd(), p);
	return !rel.startsWith("..") && !path.isAbsolute(rel) ? `./${rel}` : p;
}

export function formatCost(c: number): string {
	if (c < 0.01) return `$${c.toFixed(4)}`;
	if (c < 1) return `$${c.toFixed(3)}`;
	return `$${c.toFixed(2)}`;
}

export function formatDuration(sec: number): string {
	if (sec < 60) return `${sec}s`;
	const m = Math.floor(sec / 60);
	const s = sec % 60;
	return `${m}m${s.toString().padStart(2, "0")}s`;
}
