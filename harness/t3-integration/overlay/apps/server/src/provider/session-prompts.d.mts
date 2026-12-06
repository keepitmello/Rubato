export interface SessionPromptEntry { id: string; label: string; source: string; missing?: true }
export interface SessionPromptPlaces {
  readonly registry: string;
  readonly folder: string;
  readonly extras: readonly string[];
  readonly agyAgentsDir: string;
}
export function sessionPromptPlaces(options?: { readonly home?: string }): SessionPromptPlaces;
export function listSessionPrompts(places?: SessionPromptPlaces): Promise<SessionPromptEntry[]>;
export function registerSessionPrompt(file: unknown, places?: SessionPromptPlaces): Promise<SessionPromptEntry>;
export function unregisterSessionPrompt(id: unknown, places?: SessionPromptPlaces): Promise<SessionPromptEntry[]>;
export function renameSessionPrompt(id: unknown, label: unknown, places?: SessionPromptPlaces): Promise<SessionPromptEntry[]>;
export function resolveSessionPrompt(choice: unknown, places?: SessionPromptPlaces): Promise<{ text: string; label: string; source?: string }>;
export function resolveCustomAgyAgentPrompt(
  agentName: unknown,
  places?: Pick<SessionPromptPlaces, "agyAgentsDir">,
): Promise<{ readonly text: string; readonly label: string; readonly source: string } | null>;
