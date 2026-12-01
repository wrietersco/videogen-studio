// src/main/agent/types.ts  (A creates it; B copies it verbatim if A has not merged yet)
import type { ZodTypeAny } from 'zod'
export type Safety = 'open' | 'confirm' | 'human_only'
export interface AgentTool {
  name: string                // snake_case, unique
  description: string         // written for an AI agent
  input: ZodTypeAny           // zod object schema
  safety: Safety
  run(args: any, ctx: AgentContext): Promise<unknown>
}
export interface AgentContext {
  window(): Electron.BrowserWindow | null
  confirm(question: string): Promise<boolean>   // Allow/Deny shown to the person
}
