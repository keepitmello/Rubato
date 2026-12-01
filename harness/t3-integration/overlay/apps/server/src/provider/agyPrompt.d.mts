interface Summary {
  label: string;
  source?: string;
  createdAt: string;
}
export function savePrompt(state: string, thread: string, prompt: Omit<Summary, "createdAt"> & { text: string }): Promise<Summary>;
export function readPrompt(state: string, thread: string): Promise<(Summary & { text: string }) | null>;
export function readLeadPrompt(state: string, thread: string): Promise<{ text: string; createdAt: string } | null>;
export function saveLeadPrompt(state: string, thread: string, text: string): Promise<{ text: string; createdAt: string }>;
export function readAgentBody(home: string, agent?: string): Promise<string | null>;
export function installPromptAgent(home: string, text: string): Promise<string>;
export function installLeadSnapshotAgent(home: string, text: string): Promise<string>;
export function verifyProfileAgent(home: string, geminiHome: string, agent: string): Promise<void>;
