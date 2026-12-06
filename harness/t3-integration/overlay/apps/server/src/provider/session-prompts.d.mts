interface Entry { id: string; label: string; source: string }
export interface SessionPromptPlaces {
  readonly folder: string;
  readonly extras: readonly string[];
  readonly agyAgentsDir: string;
}
export function sessionPromptPlaces(options?: { readonly home?: string }): SessionPromptPlaces;
export function listSessionPrompts(places?: SessionPromptPlaces): Promise<Entry[]>;
export function openSessionPromptFolder(places?: SessionPromptPlaces): Promise<{folder: string}>;
export function resolveSessionPrompt(choice: unknown, places?: SessionPromptPlaces): Promise<{ text: string; label: string; source?: string }>;
export function resolveCustomAgyAgentPrompt(
  agentName: unknown,
  places?: SessionPromptPlaces,
): Promise<{ readonly text: string; readonly label: string; readonly source: string } | null>;
