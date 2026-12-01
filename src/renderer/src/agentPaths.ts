/** Files an AI agent "drops" onto a drop zone are synthetic, so webUtils can't give them a path — we remember the real one here. */
const paths = new WeakMap<File, string>()

export function rememberAgentFile(f: File, path: string): void {
  paths.set(f, path)
}

export function agentFilePath(f: File): string | undefined {
  return paths.get(f)
}
