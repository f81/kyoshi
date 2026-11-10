/** Markdown-export helpers shared by cell models. */

/** LaTeX control words that start with `\n`; a literal `\n` followed by one of
 * these is real math, any other `\n` is a doubly-escaped newline. */
const LATEX_N_COMMANDS: Record<string, true> = {
	nabla: true, natural: true, nc: true, ne: true, nearrow: true, neg: true,
	neq: true, nequiv: true, newcommand: true, newenvironment: true,
	newline: true, newpage: true, nexists: true, ni: true, nLeftarrow: true,
	nLeftrightarrow: true, nRightarrow: true, nleftarrow: true,
	nleftrightarrow: true, nleq: true, nleqq: true, nleqslant: true,
	nless: true, nlessgtr: true, nmid: true, noalign: true, nobreak: true,
	noindent: true, nolimits: true, nonumber: true, normalsize: true,
	not: true, notin: true, nparallel: true, nprec: true, npreceq: true,
	nrightarrow: true, nshortmid: true, nshortparallel: true, nsim: true,
	nsubseteq: true, nsubseteqq: true, nsucc: true, nsucceq: true,
	nsupseteq: true, nsupseteqq: true, ntriangleleft: true,
	ntrianglelefteq: true, ntriangleright: true, ntrianglerighteq: true,
	nu: true, nvDash: true, nVdash: true, nVDash: true, nvdash: true,
	nwarrow: true, napprox: true, ncong: true, ngeq: true, ngeqq: true,
	ngeqslant: true, ngtr: true, ngtrless: true,
};

/** Repair newlines the model escaped twice: the RPC tool path embeds JSON in
 * a JSON string, and a mis-escaped `\\n` reaches us as the two characters
 * backslash + n. LaTeX control words (`\neq`, `\nu`, …) and fenced code are
 * left untouched; `\n` before any other text becomes a real newline. */
export function repairEscapedNewlines(md: string): string {
	if (!md.includes("\\n")) return md;
	let inFence = false;
	return md
		.split("\n")
		.map((line) => {
			if (/^\s*(```|~~~)/.test(line)) {
				inFence = !inFence;
				return line;
			}
			return inFence ? line : repairLine(line);
		})
		.join("\n");
}

function repairLine(line: string): string {
	if (!line.includes("\\n")) return line;
	let out = "";
	for (let i = 0; i < line.length; i++) {
		if (line[i] !== "\\") {
			out += line[i];
			continue;
		}
		if (line[i + 1] === "\\") {
			out += "\\\\";
			i++;
			continue;
		}
		if (line[i + 1] !== "n") {
			out += "\\";
			continue;
		}
		let end = i + 2;
		while (end < line.length && /[A-Za-z]/.test(line[end]!)) end++;
		if (LATEX_N_COMMANDS["n" + line.slice(i + 2, end)] === true) {
			out += line.slice(i, end);
			i = end - 1;
			continue;
		}
		out += "\n";
		i++;
	}
	return out;
}

/** An Obsidian callout block: `> [!type]- title` followed by `> ` body lines. */
export function callout(type: string, title: string, body: string[], collapsed = false): string[] {
	const head = `> [!${type}]${collapsed ? "-" : ""}${title ? ` ${title}` : ""}`;
	return [head, ...body.map((l) => `> ${l}`)];
}
