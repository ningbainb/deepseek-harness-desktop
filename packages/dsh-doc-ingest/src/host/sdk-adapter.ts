import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'

export type { Context } from '@deepseek-ai/cordis'
export type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
export type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { 'document-scan-vision': true }
}