import { stripVTControlCharacters } from 'node:util';
const MIN_DENOISE_CHARS = 2500;
/** Classify recognizable command invocations, never interpreting the output as a command. */
function ruleFor(command) {
    if (/[;&|\r\n]/u.test(command))
        return undefined;
    const text = command.trim().replace(/^(?:(?:pnpm|npm|npx|yarn|bun)(?:\.cmd)?\s+(?:run\s+|exec\s+(?:--\s+)?|dlx\s+)?)/iu, '');
    const gitOperation = /^git(?:\.exe)?\s+(status|diff|log)(?:\s|$)/iu.exec(text)?.[1].toLowerCase();
    if (gitOperation)
        return { rule: 'git', gitOperation };
    if (/^(?:test(?:\s|$)|(?:vitest|jest|pytest)(?:\s|$)|node(?:\.exe)?\s+--test(?:\s|$)|cargo\s+test(?:\s|$))/iu.test(text))
        return { rule: 'test' };
    if (/^(?:(?:tsc|eslint|build)(?:\s|$)|cargo\s+(?:build|check)(?:\s|$))/iu.test(text))
        return { rule: 'build' };
    return undefined;
}
/** Produce a shorter projection only. The caller must retain original output before using it. */
export function denoiseCommandOutput(raw, command, settings) {
    if (!settings.enabled || raw.length <= MIN_DENOISE_CHARS)
        return undefined;
    const { rule, gitOperation } = ruleFor(command) ?? {};
    if (rule && !settings[rule])
        return undefined;
    const lines = stripVTControlCharacters(raw).split(/\r\n|[\r\n]/u);
    const tap = lines[0] === 'TAP version 13';
    const out = [];
    let passing = 0;
    let duplicateDiagnostics = 0;
    let hiddenGitChanges = 0;
    let hunkLines = 0;
    let shortCommits = 0;
    let insideHunk = false;
    let stderr = false;
    let statusSection = '';
    const seenDiagnostics = new Set();
    const statusCounts = new Map();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\[stderr\]\s*$/iu.test(line))
            stderr = true;
        if (!stderr && rule === 'test' && isPassingTest(line)) {
            if (tap && out.at(-1) === lines[i - 1] && isDefaultTapSuccess(lines, i)) {
                out.pop();
                i += 4;
            }
            passing++;
            continue;
        }
        if (!stderr && rule === 'build' && /^(?:.+\(\d+,\d+\):\s+(?:error|warning)\s+[A-Z]+\d+|.+:\d+:\d+:\s+(?:error|warning)|(?:error|warning)\[[A-Z]\d+\]:)/u.test(line)) {
            if (seenDiagnostics.has(line)) {
                duplicateDiagnostics++;
                continue;
            }
            seenDiagnostics.add(line);
        }
        if (!stderr && rule === 'git') {
            if (gitOperation === 'status') {
                if (/^(Changes to be committed|Changes not staged for commit|Unmerged paths):$/u.test(line))
                    statusSection = line;
                const xy = /^([ MADRCUT?!]{2})\s+\S/u.exec(line)?.[1];
                const change = /^\t(modified|new file|deleted|renamed|copied|typechange):/u.exec(line)?.[1];
                const kind = xy ? JSON.stringify(xy) : change && (statusSection ? statusSection + ' ' + change : change);
                if (kind) {
                    const count = (statusCounts.get(kind) ?? 0) + 1;
                    statusCounts.set(kind, count);
                    if (count > 12)
                        continue;
                }
            }
            if (gitOperation === 'log' && /^[a-f0-9]{7,40} \S/u.test(line) && ++shortCommits > 30)
                continue;
            if (/^(?:diff --git|commit )/u.test(line))
                insideHunk = false;
            if (/^@@ /u.test(line)) {
                insideHunk = true;
                hunkLines = 0;
            }
            else if (insideHunk && /^[ +\-]/u.test(line) && ++hunkLines > 4) {
                hiddenGitChanges++;
                continue;
            }
        }
        if (line.trim() === '' && out.at(-1)?.trim() === '')
            continue;
        if (!stderr && /^(?:warn(?:ing)?\b|npm warn\b)/iu.test(line)) {
            let repetitions = 1;
            while (lines[i + repetitions] === line)
                repetitions++;
            if (repetitions > 1) {
                out.push(`${line} [repeated ${repetitions} times]`);
                i += repetitions - 1;
                continue;
            }
        }
        out.push(line);
    }
    if (passing)
        out.push(`[${passing} successful test records omitted]`);
    if (duplicateDiagnostics)
        out.push(`[${duplicateDiagnostics} duplicate build diagnostics omitted]`);
    if (hiddenGitChanges)
        out.push(`[${hiddenGitChanges} Git hunk lines omitted]`);
    if (shortCommits > 30)
        out.push(`[${shortCommits - 30} earlier Git commits omitted]`);
    for (const [kind, count] of statusCounts) {
        if (count > 12)
            out.push(`[${count - 12} more Git status entries of type ${kind}]`);
    }
    const text = out.join('\n').trimEnd();
    return raw.length - text.length >= 220 ? text : undefined;
}
/** Fold complete success records in a settled Node TAP preview, preserving the other bytes. */
export function denoiseTestOutputPreview(raw, command, settings) {
    if (!settings.enabled || !settings.test || raw.length <= MIN_DENOISE_CHARS || ruleFor(command)?.rule !== 'test')
        return undefined;
    // Keep the separators so that incomplete lines and diagnostics retain their exact spelling.
    const parts = raw.split(/(\r\n|[\r\n])/u);
    const lines = parts.filter((_, index) => index % 2 === 0);
    const summary = lines.slice(-16);
    if (!summary.some(line => /^# tests \d+$/u.test(line)) || !summary.some(line => /^# fail \d+$/u.test(line)))
        return undefined;
    const retained = [];
    let passing = 0;
    for (let i = 0; i < lines.length; i++) {
        if (isDefaultTapSuccess(lines, i + 1)) {
            passing++;
            i += 5;
        }
        else {
            retained.push(lines[i], parts[i * 2 + 1] ?? '');
        }
    }
    if (passing === 0)
        return undefined;
    const text = retained.join('') + `\n[${passing} successful test records omitted from the truncated stdout preview]`;
    return raw.length - text.length >= 220 ? text : undefined;
}
function isDefaultTapSuccess(lines, index) {
    const result = lines[index] ?? '';
    const title = /^ok \d+ - (.+)$/u.exec(result)?.[1];
    return title !== undefined && isPassingTest(result) && lines[index - 1] === `# Subtest: ${title}`
        && lines[index + 1] === '  ---' && /^  duration_ms: \d+(?:\.\d+)?(?:e[+-]?\d+)?$/u.test(lines[index + 2] ?? '')
        && lines[index + 3] === "  type: 'test'" && lines[index + 4] === '  ...';
}
function isPassingTest(line) {
    if (/^ok \d+ - /u.test(line))
        return !/\s#\s*(?:skip|todo)\b/iu.test(line);
    if (/^test \S+ \.\.\. ok$/u.test(line))
        return true;
    return /^(?:(?:PASS|PASSED)\s+\S|\s*[\u2713\u221a]\s+\S|.+::\w+\s+PASSED(?:\s+\[.*\])?$)/u.test(line);
}
