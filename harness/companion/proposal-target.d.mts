export function proposalEnvironment(env?: NodeJS.ProcessEnv): string
export function readProposalSource(root: string, name: string, options: {
  memoryRoot: string; env?: NodeJS.ProcessEnv; home?: string
}): string
