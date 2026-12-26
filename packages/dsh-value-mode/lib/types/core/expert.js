import { defineTool } from '@deepseek-ai/dsh-tools';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { isCompleteModelRoute, isEffectivelyActive, resolveEffectiveConfig, resolveResolvedConfig, resolveSessionConfig } from "./config.js";
import { buildExpertSystemPrompt } from "./policy.js";
import { hasReportedUsage } from "./routed-call.js";
import { isLiveSession } from "./session-controls.js";
import { valueModeState } from "./state.js";
function readDefaultExpert(ctx) {
    const service = ctx.agentDefaultModel;
    try {
        const selection = service?.currentSelection?.();
        return isCompleteModelRoute(selection) ? { ...selection } : undefined;
    }
    catch {
        return undefined;
    }
}
export function consultExpertCallView(args) {
    const purposeLabels = {
        architecture: '架构分析 (Architecture)',
        plan: '方案规划 (Plan)',
        debug: '疑难排查 (Debug)',
        review: '代码审查 (Review)',
    };
    return {
        card: 'generic',
        title: `兼容专家咨询 · ${purposeLabels[args.purpose] || args.purpose}`,
        kind: 'read',
        rawInput: args,
    };
}
const expertSectionHeadings = [
    ['rootCause', /^(?:Root Cause|根因|原因分析|Problem Analysis)/iu],
    ['recommendation', /^(?:Recommendations?|建议|解决方案|Proposed Solution)/iu],
    ['risks', /^(?:Risks?|风险|注意事项|Tradeoffs?)/iu],
    ['verification', /^(?:Verification|验证|测试建议|Validation)/iu],
    ['reviewFindings', /^(?:Review Findings|审查意见|审查结论|Code Review)/iu],
];
function readExpertSections(text) {
    const sections = {};
    let fence;
    let active;
    for (const marker of text.matchAll(/^ {0,3}(`{3,}|~{3,}|#{1,6}(?=[\t ]|$))([^\r\n]*)/gmu)) {
        const [, prefix, remainder] = marker;
        if (fence !== undefined) {
            if (prefix[0] === fence[0] && prefix.length >= fence.length && remainder.trim() === '')
                fence = undefined;
            continue;
        }
        if (prefix[0] !== '#') {
            fence = prefix;
            continue;
        }
        if (active && prefix.length > active.level)
            continue;
        if (active)
            sections[active.key] = text.slice(active.start, marker.index).trim();
        const title = remainder.trim();
        const key = expertSectionHeadings.find(([, label]) => label.test(title))?.[0];
        active = key !== undefined && sections[key] === undefined
            ? { key, start: marker.index, level: prefix.length }
            : undefined;
    }
    if (active)
        sections[active.key] = text.slice(active.start).trim();
    return sections;
}
export function parseExpertResponse(rawText, purpose) {
    const clean = rawText.trim();
    if (!clean) {
        return {
            summary: '专家未返回有效文本',
            recommendation: '请由主力模型继续尝试或检查专家模型配置。',
        };
    }
    const sections = readExpertSections(rawText);
    const summary = clean.length > 500 ? clean.slice(0, 500) + '...' : clean;
    return {
        summary,
        ...sections,
        recommendation: sections.recommendation ?? clean,
        ...(purpose === 'review' && sections.reviewFindings === undefined ? { reviewFindings: clean } : {}),
    };
}
export function createConsultExpertTool(ctx, getConfig, getTurn = () => undefined) {
    return defineTool({
        name: 'consult_expert',
        description: 'Legacy compatibility tool for integrations that still request a bounded expert consultation. ' +
            'Normal Value Mode routing already uses the expert model as the top-level controller and the executor model ' +
            'for delegated child agents; do not call this tool for ordinary routing. The consultant does not execute tools. ' +
            'Provide a concise, bounded brief of facts, critical code snippets, and specific questions in `context`.',
        parameters: {
            purpose: {
                type: 'string',
                required: true,
                enum: ['architecture', 'plan', 'debug', 'review'],
                description: 'The explicit purpose of the expert consultation: architecture, plan, debug, or review.',
            },
            question: {
                type: 'string',
                required: true,
                description: 'The exact question or analytical problem for the expert to solve.',
            },
            context: {
                type: 'string',
                required: true,
                description: 'A compact Expert Brief containing only relevant facts, key errors, constraints, and necessary code snippets (bounded size).',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    success: { type: 'boolean', required: true },
                    purpose: { type: 'string', required: true },
                    summary: { type: 'string', required: true },
                    recommendation: { type: 'string', required: true },
                    rootCause: { type: 'string' },
                    risks: { type: 'string' },
                    verification: { type: 'string' },
                    reviewFindings: { type: 'string' },
                    model: { type: 'string', required: true },
                    fallbackNote: { type: 'string' },
                },
            },
            render: (_args, value) => {
                const val = value;
                const lines = [`**兼容专家咨询结论 (${val.model})**`, ''];
                if (val.fallbackNote) {
                    lines.push(`> 提示: ${val.fallbackNote}`, '');
                }
                lines.push(val.summary);
                if (val.rootCause) {
                    lines.push('', '---', '**根因分析:**', val.rootCause);
                }
                if (val.recommendation && val.recommendation !== val.summary) {
                    lines.push('', '---', '**方案建议:**', val.recommendation);
                }
                if (val.risks) {
                    lines.push('', '---', '**风险评估:**', val.risks);
                }
                if (val.verification) {
                    lines.push('', '---', '**验证建议:**', val.verification);
                }
                return [{ type: 'text', text: lines.join('\n') }];
            },
        },
        presentCall: consultExpertCallView,
        async execute(rawArgs, exec) {
            const args = rawArgs;
            const globalConfig = getConfig();
            const legacySessionId = exec?.sessionId;
            const session = exec?.agent?.session;
            const sessionId = session?.id ?? (legacySessionId || 'default');
            // The SDK restores exec.signal to the outer wrapper when this tool returns.
            const signal = exec.signal;
            const effectiveConfig = resolveEffectiveConfig(resolveSessionConfig(globalConfig, valueModeState.getSessionOverride(sessionId)), readDefaultExpert(ctx));
            const resolved = resolveResolvedConfig(effectiveConfig);
            // Guardrail 1: Check if Value Mode is effectively active
            if (!isEffectivelyActive(effectiveConfig)) {
                return {
                    success: false,
                    purpose: args.purpose,
                    summary: '性价比模式未开启或专家模型未配置完整。',
                    recommendation: '请由主力模型直接进行分析与实现。',
                    model: 'none',
                    fallbackNote: 'Value Mode is not active or missing expert configuration.',
                };
            }
            const cancelledResult = () => ({
                success: false,
                purpose: args.purpose,
                summary: '专家模型咨询已取消。',
                recommendation: '',
                model: resolved.expert.provider + '/' + resolved.expert.model,
                fallbackNote: 'Expert call cancelled.',
            });
            if (signal?.aborted)
                return cancelledResult();
            // Guardrail 2: Hard recursion depth limit
            const currentDepth = valueModeState.getDepth(sessionId);
            if (currentDepth >= resolved.maxDepth) {
                return {
                    success: false,
                    purpose: args.purpose,
                    summary: '已达到专家调用最大递归深度，禁止嵌套调用专家。',
                    recommendation: '由当前模型直接执行，避免循环递归调用。',
                    model: resolved.expert.model || 'expert',
                    fallbackNote: `Maximum consultation depth (${resolved.maxDepth}) reached.`,
                };
            }
            const turn = session === undefined ? undefined : getTurn(session);
            if (turn !== undefined && !valueModeState.reserveTurnExpertCall(sessionId, turn, resolved.maxExpertCallsPerTurn)) {
                return {
                    success: false,
                    purpose: args.purpose,
                    summary: '已达到本轮的专家咨询次数上限。',
                    recommendation: '请由当前模型根据现有上下文继续。',
                    model: `${resolved.expert.provider}/${resolved.expert.model}`,
                    fallbackNote: `Expert call limit (${resolved.maxExpertCallsPerTurn}) for this turn reached.`,
                };
            }
            // Guardrail 3: Hard context bound
            let boundedContext = args.context ?? '';
            if (boundedContext.length > resolved.maxContextChars) {
                boundedContext =
                    boundedContext.slice(0, resolved.maxContextChars) +
                        `\n\n[Context truncated: exceeded maxContextChars limit of ${resolved.maxContextChars}]`;
            }
            const expertProvider = resolved.expert.provider;
            const expertModel = resolved.expert.model;
            const systemPrompt = buildExpertSystemPrompt(args.purpose);
            const userPrompt = `[Expert Consultation Request]\n` +
                `Purpose: ${args.purpose}\n` +
                `Question: ${args.question}\n\n` +
                `[Expert Brief Context]\n` +
                `${boundedContext}`;
            const userMessage = createUserMessage({
                content: [{ type: 'text', text: userPrompt }],
                source: { kind: 'user' },
            });
            const generateOptions = {
                provider: expertProvider,
                model: expertModel,
                system: systemPrompt,
                messages: [userMessage],
                maxTokens: resolved.maxOutputTokens,
                signal,
            };
            valueModeState.enterExpertCall(sessionId);
            const startTime = Date.now();
            let fullText = '';
            let usage;
            let terminalFailure;
            let started = false;
            let counted = false;
            const cancellation = Promise.withResolvers();
            const onAbort = () => cancellation.resolve();
            signal?.addEventListener('abort', onAbort, { once: true });
            try {
                const stream = ctx.llm.stream(generateOptions);
                started = true;
                const consume = async () => {
                    for await (const chunk of stream) {
                        if (signal?.aborted) {
                            // Only the pending read can supply a missing receipt. Never
                            // resume a cancelled stream or recreate a released session.
                            if (!usage && chunk.type === 'usage' && hasReportedUsage(chunk.usage)) {
                                if (!counted)
                                    usage = { ...chunk.usage };
                                else if (session && ctx.fiber.uid !== null && isLiveSession(ctx, session)) {
                                    valueModeState.recordRouteUsage(session.id, 'main', chunk.usage);
                                }
                            }
                            return;
                        }
                        if (chunk.type === 'text-delta') {
                            fullText += chunk.text;
                        }
                        else if (chunk.type === 'usage' && hasReportedUsage(chunk.usage)) {
                            usage = { ...chunk.usage };
                        }
                        else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
                            terminalFailure = chunk.reason;
                        }
                    }
                };
                // An adapter can stay blocked in next() after abort. Only this caller
                // publishes the result and releases the depth guard.
                await Promise.race([consume(), cancellation.promise]);
                if (terminalFailure?.kind === 'aborted' || signal?.aborted)
                    return cancelledResult();
                if (terminalFailure !== undefined) {
                    const { code } = terminalFailure.failure;
                    const suffix = /^[A-Z0-9_]{1,64}$/u.test(code) ? ' (' + code + ')' : '';
                    throw new Error('Expert provider ended the response with an error' + suffix);
                }
                if (fullText.trim() === '')
                    throw new Error('Expert model returned no text');
                const durationMs = Date.now() - startTime;
                const parsed = parseExpertResponse(fullText, args.purpose);
                // Record into history
                valueModeState.recordConsultation(sessionId, {
                    purpose: args.purpose,
                    question: args.question,
                    summary: parsed.summary,
                    tokens: {
                        inputTokens: usage?.inputTokens ?? 0,
                        outputTokens: usage?.outputTokens ?? 0,
                    },
                    durationMs,
                });
                return {
                    success: true,
                    purpose: args.purpose,
                    ...parsed,
                    model: `${expertProvider}/${expertModel}`,
                };
            }
            catch (err) {
                if (terminalFailure?.kind === 'aborted' || signal?.aborted)
                    return cancelledResult();
                const errorMessage = err instanceof Error ? err.message : String(err);
                return {
                    success: false,
                    purpose: args.purpose,
                    summary: `专家模型咨询失败: ${errorMessage}`,
                    recommendation: '专家服务暂时不可用，本次请由主力模型直接根据现有上下文继续完成任务。',
                    model: `${expertProvider}/${expertModel}`,
                    fallbackNote: `Expert call failed: ${errorMessage}. Falling back to primary executor.`,
                };
            }
            finally {
                signal?.removeEventListener('abort', onAbort);
                if (started) {
                    valueModeState.recordExpertCall(sessionId, undefined, usage);
                    counted = true;
                }
                valueModeState.exitExpertCall(sessionId);
            }
        },
    });
}
