import { isSkillDraftName, type SkillDraftInput } from './skill-candidates.ts'

export const TASK_SKILL_DISTILLATION_PATH = '/api/dsh-task-board/v3/skill-distillation'
export const MAX_SKILL_DISTILLATION_STEPS = 8
const SOURCE_COUNT = 2
const MAX_DESCRIPTION_LENGTH = 1024
const MAX_BODY_LENGTH = 24576

export interface SkillDistillationStep {
  kind:
    | 'calendar-all-day'
    | 'calendar-timed'
    | 'calendar-mixed'
    | 'epub'
    | 'zip'
    | 'file-ops'
    | 'shell-test'
    | 'spreadsheet'
    | 'document'
    | 'code-review'
  recovered: boolean
}

export interface SkillDistillationReply {
  draft: SkillDraftInput & { baseVersion: number; sourceProof: string }
  sources: number
}

type Locale = 'zh' | 'en'
type StepKind = SkillDistillationStep['kind']

interface DistillationInput {
  name: string
  locale: Locale
  traces: readonly (readonly SkillDistillationStep[])[]
  base?: SkillDraftInput & { version: number }
}

interface StepGuide {
  output: string
  inputs: string
  operation: string
  verify: string
  correct: string
}

const englishCalendar = {
  inputs: 'Prepare 1 to 50 events with a `summary` and `start` for each event. Include the requested `end`, `description` and `location` when supplied.',
  operation: 'Call `utility_kit` with `operation` set to `ics` and the prepared `events` array. An optional `filename` must be a single filename ending in `.ics`. Expect one `.ics` attachment.',
  verify: 'Read the attached `.ics` with a local calendar parser or preview. Check the event count and summaries against the request.',
  allDay: 'Use `YYYY-MM-DD` for all-day `start` and `end` dates. The end date is exclusive. For an inclusive date range, set `end` to the day after the last included day.',
  timed: 'Use ISO date-times with an explicit UTC offset for timed `start` and `end` values. Use the requested time zone and the offset applicable at each endpoint.',
  verifyDay: 'Check `DTSTART;VALUE=DATE` and any requested `DTEND;VALUE=DATE` against the intended calendar dates and exclusive end.',
  verifyTime: 'Check `DTSTART` and any requested `DTEND` against the intended UTC instants.',
  correct: 'Check that a supplied `end` is later than `start` and that both use the same form.',
}

const chineseCalendar = {
  inputs: '准备 1 至 50 条事件，每条包含 `summary` 和 `start`。用户提供结束时间、说明或地点时，填写对应的 `end`、`description` 和 `location`。',
  operation: '调用 `utility_kit`，将 `operation` 设为 `ics` 并传入 `events` 数组。可选的 `filename` 应为以 `.ics` 结尾的单个文件名。预期返回一份 `.ics` 附件。',
  verify: '用本地日历解析器或预览工具读取 `.ics` 附件，核对事件数量和标题。',
  allDay: '全天事件的 `start` 和 `end` 使用 `YYYY-MM-DD`。结束日期不包含在事件内。用户指定含首尾日期的区间时，将 `end` 设为最后一天的次日。',
  timed: '定时事件的 `start` 和 `end` 使用带明确 UTC 偏移的 ISO 日期时间。依据用户指定的时区，分别确定起止时刻的偏移。',
  verifyDay: '核对 `DTSTART;VALUE=DATE` 及用户要求的 `DTEND;VALUE=DATE`，确认日期和不含结束日的约定正确。',
  verifyTime: '核对 `DTSTART` 及用户要求的 `DTEND` 是否对应预期的 UTC 时刻。',
  correct: '检查已填写的 `end` 是否晚于 `start`，并确认两个字段使用相同格式。',
}

const englishSteps: Record<StepKind, StepGuide> = {
  'calendar-all-day': {
    output: 'export an all-day calendar',
    inputs: `${englishCalendar.inputs} ${englishCalendar.allDay}`,
    operation: englishCalendar.operation,
    verify: `${englishCalendar.verify} ${englishCalendar.verifyDay}`,
    correct: `${englishCalendar.correct} Recheck the dates and the exclusive end before retrying.`,
  },
  'calendar-timed': {
    output: 'export a timed calendar',
    inputs: `${englishCalendar.inputs} ${englishCalendar.timed}`,
    operation: englishCalendar.operation,
    verify: `${englishCalendar.verify} ${englishCalendar.verifyTime}`,
    correct: `${englishCalendar.correct} Ask the user to clarify any missing or ambiguous time zone before retrying.`,
  },
  'calendar-mixed': {
    output: 'export a calendar with all-day and timed events',
    inputs: `${englishCalendar.inputs} ${englishCalendar.allDay} ${englishCalendar.timed}`,
    operation: englishCalendar.operation,
    verify: `${englishCalendar.verify} ${englishCalendar.verifyDay} ${englishCalendar.verifyTime}`,
    correct: `${englishCalendar.correct} Recheck the date form or offset for each affected event before retrying.`,
  },
  epub: {
    output: 'create an EPUB 3 book',
    inputs: 'Collect the book title and at least one chapter in reading order. Each of the 1 to 32 chapters needs a title and a plain-text body. Separate paragraphs with blank lines. Keep the combined chapter text within 512 KiB.',
    operation: 'Call `utility_kit` with `operation` set to `epub` and a `book` with `title` and `chapters`. Set `title` and `body` in each chapter. Add `author` and a BCP 47 `language` tag when known. An optional `filename` must end in `.epub`. Expect one EPUB 3 attachment.',
    verify: 'Open the attached EPUB in a local reader or validator. Check the `application/epub+zip` media type, title, table of contents, chapter order and text against the prepared book.',
    correct: 'Fill in missing titles or chapter text and correct any invalid language tag. Ask the user how to split or shorten the book if it exceeds the limits.',
  },
  zip: {
    output: 'archive selected workspace files in a ZIP',
    inputs: 'Select only the regular files and directories the user asked to archive. Use distinct, nonoverlapping workspace-relative paths and check directory contents. The selection can expand to at most 128 entries and 32 MiB of uncompressed file content.',
    operation: 'Call `utility_kit` with `operation` set to `zip` and the selected `paths`. An optional `filename` must end in `.zip`. Expect one standard ZIP attachment.',
    verify: 'List the contents of the attached ZIP and run its archive integrity check in a local read-only viewer or validator. Compare the entry paths and contents with the approved files and directory contents.',
    correct: 'Check path spelling, overlapping selections, links and archive limits. Correct the selection within the user’s approved scope before retrying.',
  },
  'file-ops': {
    output: 'inspect and update target workspace files',
    inputs: 'Identify the exact workspace-relative file paths and desired edits from the current request before modifying anything.',
    operation: 'Read the target files to confirm current structure, then apply minimal, surgical edits using local file tools within the authorized workspace.',
    verify: 'Re-read the modified sections or inspect the diff to confirm syntax, formatting, and all requested changes are complete with no unintended edits.',
    correct: 'If a match or write fails, re-read the affected line range and reconcile whitespace or path changes before retrying.',
  },
  'shell-test': {
    output: 'run local verification commands or tests',
    inputs: 'Confirm the project working directory and select the targeted build, lint, or test command matching the modified files.',
    operation: 'Run the targeted local shell command inside the workspace and capture exit status and concise failure diagnostics.',
    verify: 'Confirm a zero exit code and review the reported pass/fail summary to verify the requested behavior.',
    correct: 'Inspect the first failing assertion or compiler diagnostic, fix the root cause, and rerun the targeted check.',
  },
  spreadsheet: {
    output: 'analyze or generate a structured spreadsheet',
    inputs: 'Gather the source table paths, required columns, formulas, aggregation rules, and target output filename.',
    operation: 'Inspect tabular inputs with local spreadsheet/table tools, compute validated summaries, and write the requested worksheet.',
    verify: 'Check row counts, column headers, totals, and numeric formatting against the source records.',
    correct: 'Resolve missing headers, type mismatches, or duplicate rows, then regenerate and recheck the totals.',
  },
  document: {
    output: 'produce a structured local document or artifact',
    inputs: 'Collect the required outline, source facts, audience tone, and target output format from the user request.',
    operation: 'Draft and generate the structured document using local document or artifact tools, keeping all referenced data traceable.',
    verify: 'Review headings, key metrics, citations, and formatting consistency against the user’s acceptance criteria.',
    correct: 'Fill in missing sections or fix formatting discrepancies before delivering the final output.',
  },
  'code-review': {
    output: 'audit code changes and summarize actionable findings',
    inputs: 'Determine the target branch, commit range, or file set and the quality/security criteria to inspect.',
    operation: 'Inspect the diff and relevant symbol definitions with read-only code inspection tools, prioritizing correctness, regressions, and security risks.',
    verify: 'Cross-check every reported finding against the actual file lines and confirm no false positives or missed edge cases.',
    correct: 'If context is ambiguous, inspect surrounding callers and tests before finalizing the review verdict.',
  },
}

const chineseSteps: Record<StepKind, StepGuide> = {
  'calendar-all-day': {
    output: '导出全天日历',
    inputs: `${chineseCalendar.inputs} ${chineseCalendar.allDay}`,
    operation: chineseCalendar.operation,
    verify: `${chineseCalendar.verify} ${chineseCalendar.verifyDay}`,
    correct: `${chineseCalendar.correct} 重试前复核日期和不含结束日的约定。`,
  },
  'calendar-timed': {
    output: '导出定时日历',
    inputs: `${chineseCalendar.inputs} ${chineseCalendar.timed}`,
    operation: chineseCalendar.operation,
    verify: `${chineseCalendar.verify} ${chineseCalendar.verifyTime}`,
    correct: `${chineseCalendar.correct} 时区缺失或有歧义时，先请用户确认再重试。`,
  },
  'calendar-mixed': {
    output: '导出包含全天和定时事件的日历',
    inputs: `${chineseCalendar.inputs} ${chineseCalendar.allDay} ${chineseCalendar.timed}`,
    operation: chineseCalendar.operation,
    verify: `${chineseCalendar.verify} ${chineseCalendar.verifyDay} ${chineseCalendar.verifyTime}`,
    correct: `${chineseCalendar.correct} 重试前逐条核对相关事件的日期格式或 UTC 偏移。`,
  },
  epub: {
    output: '制作 EPUB 3 电子书',
    inputs: '准备书名和按阅读顺序排列的 1 至 32 章。每章需要标题和纯文本正文，段落以空行分隔。章节正文合计不得超过 512 KiB。',
    operation: '调用 `utility_kit`，将 `operation` 设为 `epub`，传入含 `title` 和 `chapters` 的 `book`。每章填写 `title` 和 `body`。已知作者或语言时可填 `author` 和符合 BCP 47 的 `language` 标签。可选的 `filename` 应以 `.epub` 结尾。预期返回一份 EPUB 3 附件。',
    verify: '用本地阅读器或校验器打开 EPUB 附件，核对 `application/epub+zip` 媒体类型、书名、目录、章节顺序和正文。',
    correct: '补齐缺少的书名、章节名或正文，修正无效的语言标签。超出限制时，询问用户如何拆分或缩减内容。',
  },
  zip: {
    output: '将所选工作区文件打包为 ZIP',
    inputs: '选择用户要求打包的普通文件和目录，使用互不重叠的工作区相对路径，并核对目录内文件。展开后最多包含 128 个条目，文件的未压缩内容合计最多 32 MiB。',
    operation: '调用 `utility_kit`，将 `operation` 设为 `zip` 并传入选定的 `paths`。可选的 `filename` 应以 `.zip` 结尾。预期返回一份标准 ZIP 附件。',
    verify: '使用本地只读查看器或校验器列出 ZIP 附件中的条目并检查归档完整性，逐项对照已获准打包的文件和目录内容。',
    correct: '检查路径拼写、选区重叠、链接和归档限制。在用户已授权的范围内修正选区后重试。',
  },
  'file-ops': {
    output: '读取并修改工作区目标文件',
    inputs: '先从当前请求确认工作区相对路径、待修改范围及预期变更，避免误改无关文件。',
    operation: '先读取目标文件确认现有结构，再在已授权工作区内使用本地文件工具做最小化精确修改。',
    verify: '复查修改片段或变更差异，确认语法、格式和用户要求已完整落地且无副作用。',
    correct: '若匹配失败或路径变更，重新读取受影响行段并核对内容后再重试。',
  },
  'shell-test': {
    output: '执行本地构建或定向测试验证',
    inputs: '确认项目工作目录，选择与改动范围直接对应的构建、类型检查或测试命令。',
    operation: '在工作区内运行定向本地命令，记录退出码与关键错误摘要。',
    verify: '确认命令退出码为 0，并核对通过/失败计数与预期结果一致。',
    correct: '优先定位首个编译或断言错误，修复根因后重新运行定向检查。',
  },
  spreadsheet: {
    output: '分析或生成结构化表格',
    inputs: '明确源表格路径、字段列、统计口径与目标输出文件名。',
    operation: '使用本地表格工具读取数据、完成聚合或核对计算，并生成结构化输出表。',
    verify: '核对行数、表头、合计值与数值格式是否与源记录一致。',
    correct: '遇到缺列、格式错位或重复记录时先修正清洗规则，再重新生成并复核合计。',
  },
  document: {
    output: '生成结构化文档或交付物',
    inputs: '确认文档大纲、核心事实来源、目标受众与交付格式要求。',
    operation: '使用本地文档或产物工具组织内容并生成交付物，确保关键数据可追溯。',
    verify: '逐项对照验收标准检查标题层级、关键指标、引用来源和排版一致性。',
    correct: '补齐缺失章节或修正格式问题后再交付最终文档。',
  },
  'code-review': {
    output: '审阅代码变更并输出可执行结论',
    inputs: '明确审阅的目标分支、提交区间或文件范围，以及重点关注的正确性与风险维度。',
    operation: '使用只读代码检查工具核对差异与上下游调用，按严重级别梳理潜在回归与边界风险。',
    verify: '逐条对照源码行号核实问题真实存在，避免误报或遗漏关键边界条件。',
    correct: '若上下文不充分，补充阅读调用方与相关测试后再给出最终审阅结论。',
  },
}

const UTILITY_KINDS = new Set<StepKind>(['calendar-all-day', 'calendar-timed', 'calendar-mixed', 'epub', 'zip'])

const guide = {
  en: {
    steps: englishSteps,
    trigger: (outputs: string[]) => `Use to ${outputs.join(', then ')} in an authorized local workspace.`,
    title: '## Generated procedure',
    scope: 'Use this procedure when the user requests the listed outputs. Prepare the inputs from the current request and deliver the verified attachments.',
    inputs: '### Inputs',
    operations: '### Tool operations',
    verification: '### Validate the artifacts',
    correction: '### Correct common failures',
    retry: (positions: number[]) => `Accepted runs included successful retries at these steps (${positions.join(', ')}).`,
    permissions: '### Permissions and dependencies',
    requirements: 'Use the desktop Utility Kit plugin in the local owner’s live conversation with one authorized workspace. Attachments are returned in the conversation. To save a requested workspace copy, use `destination` only with workspace write permission. Choose a new workspace-relative directory with an existing parent. Keep file processing local.',
    generalRequirements: 'Run in the local owner’s conversation inside the authorized workspace. Keep file edits, verification commands, and generated deliverables scoped to approved paths, and confirm destructive or external actions before executing.',
  },
  zh: {
    steps: chineseSteps,
    trigger: (outputs: string[]) => `用户要求在已授权的本地工作区${outputs.join('，再')}时使用。`,
    title: '## 根据已验收执行生成的流程',
    scope: '当用户要求生成下列产物时使用此流程。从当前请求获取所需输入，核验后交付附件。',
    inputs: '### 所需输入',
    operations: '### 工具操作',
    verification: '### 核验产物',
    correction: '### 修正常见错误',
    retry: (positions: number[]) => `已验收的执行记录显示，第 ${positions.join('、')} 步曾重试成功。`,
    permissions: '### 权限与依赖',
    requirements: '在本机所有者的活跃对话中使用桌面实用工具插件，确保该对话只关联一个已授权工作区。产物作为对话附件返回。用户需要保存工作区副本时，确认具备工作区写权限，再用 `destination` 指定父目录已存在的新建相对目录。所有文件处理在本机完成。',
    generalRequirements: '在本机所有者的对话和已授权工作区内运行。所有文件读写、命令验证与产物生成严格限定在已批准路径内，涉及高风险修改或外部操作前需经用户确认。',
  },
}

const PROCEDURE_START = '<!-- dsh-generated-procedure:'
const PROCEDURE_END = '<!-- /dsh-generated-procedure:'
const PROCEDURE_END_V1 = `${PROCEDURE_END}v1 -->`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStepKind(value: unknown): value is StepKind {
  return typeof value === 'string' && Object.hasOwn(englishSteps, value)
}

function isStep(value: unknown): value is SkillDistillationStep {
  return isRecord(value) && Object.keys(value).length === 2 && Object.hasOwn(value, 'kind') && Object.hasOwn(value, 'recovered')
    && isStepKind(value.kind) && typeof value.recovered === 'boolean'
}

function matchSteps(traces: DistillationInput['traces']): SkillDistillationStep[] | undefined {
  if (!Array.isArray(traces) || traces.length !== SOURCE_COUNT) return undefined
  const [first, second] = traces
  if (!Array.isArray(first) || !Array.isArray(second) || first.length === 0
    || first.length > MAX_SKILL_DISTILLATION_STEPS || first.length !== second.length) return undefined
  const matched: SkillDistillationStep[] = []
  for (const [index, left] of first.entries()) {
    const right = second[index]
    if (!isStep(left) || !isStep(right) || left.kind !== right.kind) return undefined
    matched.push({ kind: left.kind, recovered: left.recovered || right.recovered })
  }
  if (matched.every(step => UTILITY_KINDS.has(step.kind)) && matched.length > 4) return undefined
  return matched
}

function renderProcedure(steps: readonly SkillDistillationStep[], locale: Locale): string {
  const copy = guide[locale]
  const selected = steps.map(step => copy.steps[step.kind])
  const kinds = steps.map(step => step.kind).join(',')
  const retryFlags = steps.map(step => step.recovered ? '1' : '0').join('')
  const retrySteps = steps.flatMap((step, index) => step.recovered ? [index + 1] : [])
  const list = (field: 'inputs' | 'operation' | 'verify' | 'correct') =>
    selected.map((step, index) => `${index + 1}. ${step[field]}`)
  const onlyUtility = steps.every(step => UTILITY_KINDS.has(step.kind))
  return [
    `${PROCEDURE_START}v1 ${locale} ${kinds} ${retryFlags} -->`,
    copy.title, '', copy.scope, '',
    copy.inputs, '', ...list('inputs'), '',
    copy.operations, '', ...list('operation'), '',
    copy.verification, '', ...list('verify'), '',
    copy.correction, '', ...list('correct'), '',
    ...(retrySteps.length ? [copy.retry(retrySteps), ''] : []),
    copy.permissions, '', onlyUtility ? copy.requirements : copy.generalRequirements, '',
    PROCEDURE_END_V1,
  ].join('\n')
}

function readProcedure(body: string, start: number, close: number) {
  if (start < 0 || close < start || (start > 0 && body[start - 1] !== '\n')
    || body.includes(PROCEDURE_START, start + 1) || body.includes(PROCEDURE_END, close + 1)) return undefined
  const end = close + PROCEDURE_END_V1.length
  if (!body.startsWith(PROCEDURE_END_V1, close) || (end < body.length && body[end] !== '\n')) return undefined
  const header = body.slice(start, body.indexOf('\n', start))
  const match = /^<!-- dsh-generated-procedure:v1 (zh|en) ([a-z,-]+) ([01]+) -->$/u.exec(header)
  if (!match) return undefined
  const [, locale, kinds, flags] = match
  const labels = kinds.split(',')
  if (labels.length > MAX_SKILL_DISTILLATION_STEPS || labels.length !== flags.length) return undefined
  const steps: SkillDistillationStep[] = []
  for (const [index, kind] of labels.entries()) {
    if (!isStepKind(kind)) return undefined
    steps.push({ kind, recovered: flags[index] === '1' })
  }
  // Preserve any user edit inside an earlier generated block by declining automatic replacement.
  if (body.slice(start, end) !== renderProcedure(steps, locale as Locale)) return undefined
  return { end, steps }
}

function reviseProcedure(body: string, steps: SkillDistillationStep[], locale: Locale): string | undefined {
  const start = body.indexOf(PROCEDURE_START)
  const close = body.indexOf(PROCEDURE_END)
  if (start < 0 && close < 0) {
    const separator = body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n'
    return body + separator + renderProcedure(steps, locale)
  }
  const existing = readProcedure(body, start, close)
  if (!existing || !existing.steps.every((step, index) => step.kind === steps[index]?.kind)) return undefined
  const merged = steps.map((step, index) => ({
    kind: step.kind,
    recovered: step.recovered || existing.steps[index]?.recovered === true,
  }))
  if (merged.length === existing.steps.length
    && existing.steps.every((step, index) => step.recovered === merged[index].recovered)) return undefined
  return body.slice(0, start) + renderProcedure(merged, locale) + body.slice(existing.end)
}

function isPortableDraftName(value: unknown): value is string {
  return isSkillDraftName(value) && !/^(?:aux|con|nul|prn|com[0-9]|lpt[0-9])$/u.test(value)
}

function isDraftText(value: unknown, max: number, multiline = false): value is string {
  const invalid = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}]/u : /[\x00-\x1f\x7f\p{Cs}]/u
  return typeof value === 'string' && value.length <= max && value.trim() !== '' && !invalid.test(value)
}

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** The host supplies exactly two distinct, authorized execution traces as semantic steps. */
export function buildDistilledSkill({ name, locale, traces, base }: DistillationInput): SkillDraftInput | undefined {
  if (!isPortableDraftName(name) || (locale !== 'en' && locale !== 'zh')) return undefined
  const steps = matchSteps(traces)
  if (!steps) return undefined
  if (base === undefined) {
    const copy = guide[locale]
    return { name, description: copy.trigger(steps.map(step => copy.steps[step.kind].output)), body: renderProcedure(steps, locale) }
  }
  if (base.name !== name || !isVersion(base.version) || base.version === 0
    || !isDraftText(base.description, MAX_DESCRIPTION_LENGTH) || !isDraftText(base.body, MAX_BODY_LENGTH, true)) return undefined
  const body = reviseProcedure(base.body, steps, locale)
  return body !== undefined && body.length <= MAX_BODY_LENGTH ? { name, description: base.description, body } : undefined
}

export function parseSkillDistillationReply(value: unknown): SkillDistillationReply | undefined {
  if (!isRecord(value) || value.sources !== SOURCE_COUNT || !isRecord(value.draft)) return undefined
  const { name, description, body, baseVersion, sourceProof } = value.draft
  if (!isPortableDraftName(name) || !isDraftText(description, MAX_DESCRIPTION_LENGTH) || !isDraftText(body, MAX_BODY_LENGTH, true)
    || !isVersion(baseVersion) || typeof sourceProof !== 'string' || !/^[a-f0-9]{64}$/u.test(sourceProof)) return undefined
  return { draft: { name, description, body, baseVersion, sourceProof }, sources: SOURCE_COUNT }
}
