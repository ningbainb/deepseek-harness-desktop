/** Exported prose is untrusted even after selecting visible SDK blocks. */
const mask = '[redacted]';
const pathMask = '[local path]';
const secretField = /(?:\b[\w.-]{0,80}(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|passwd|pwd|private[-_]?key|cookie|credential|authorization|connection[-_]?string|database[-_]?url)[\w.-]{0,80}|密码|密钥|令牌)["']?[\t ]*[:=：][\t ]*/giu;
const sensitiveValues = /^(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\r\n,;}\]]*)/u;
export function redactShareText(text) {
    if (text.length > 2_000_000)
        throw new RangeError('Share text exceeds local preview limit');
    let clean = text.replace(/\r\n?|\u2028|\u2029/gu, '\n')
        .replace(/-----BEGIN [A-Z0-9 _-]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 _-]*PRIVATE KEY-----|$)/giu, mask)
        .replace(/\b(?:https?|file|ssh|sftp|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s<>"']+/giu, mask)
        .replace(/\bdata:[^\s<>"']+/giu, mask)
        .replace(/\b(?:Bearer|Basic)\s+[a-z\d._~+/=-]+/giu, mask)
        .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gu, mask)
        .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16})\b/gu, mask);
    // Consume the complete value, including quoted JSON/YAML with spaces.
    let index = 0;
    const parts = [];
    const fields = new RegExp(secretField);
    for (let field = fields.exec(clean); field; field = fields.exec(clean)) {
        const rest = clean.slice(fields.lastIndex);
        const yamlBlock = /^[|>][+-]?[^\n]*(?:\n(?:[\t ]+[^\n]*|(?=\n)))+/u.exec(rest);
        const end = fields.lastIndex + (yamlBlock?.[0].length ?? rest.match(sensitiveValues)?.[0].length ?? 0);
        parts.push(clean.slice(index, field.index), field[0], mask);
        index = fields.lastIndex = end;
    }
    parts.push(clean.slice(index));
    clean = parts.join('');
    // Consume whitespace within paths, including unquoted Windows home directories.
    return clean.replace(/(?:[a-z]:[\\/]|\\\\[^\\/ \r\n]+[\\/]|~[\\/]|\$\{?HOME\}?[\\/]|%USERPROFILE%[\\/]|(?<![\w/])\/(?=[^\s/]))[^\r\n<>"'|]*/giu, pathMask);
}
