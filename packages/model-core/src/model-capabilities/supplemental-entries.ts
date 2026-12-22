import type { ModelCapabilitiesSnapshotEntry } from "./types"

export const SUPPLEMENTAL_MODEL_CAPABILITIES: Record<string, ModelCapabilitiesSnapshotEntry> = {
	"claude-opus-5-6": {
		id: "claude-opus-5-6",
		family: "claude-opus",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image"],
			output: ["text"],
		},
		limit: {
			context: 1000000,
			output: 128000,
		},
	},
	"claude-sonnet-5-6": {
		id: "claude-sonnet-5-6",
		family: "claude-sonnet",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image"],
			output: ["text"],
		},
		limit: {
			context: 1000000,
			output: 128000,
		},
	},
	"kimi-k3": {
		id: "kimi-k3",
		family: "kimi",
		reasoning: true,
		temperature: true,
		toolCall: true,
		modalities: {
			input: ["text", "image", "video"],
			output: ["text"],
		},
		limit: {
			context: 262144,
			output: 262144,
		},
	},
	"kimi-k2.6": {
		id: "kimi-k2.6",
		family: "kimi",
		reasoning: true,
		temperature: true,
		toolCall: true,
		modalities: {
			input: ["text", "image", "video"],
			output: ["text"],
		},
		limit: {
			context: 262144,
			output: 262144,
		},
	},
	"gpt-5.6-sol": {
		id: "gpt-5.6-sol",
		family: "gpt",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image", "pdf"],
			output: ["text"],
		},
		limit: {
			context: 1050000,
			input: 922000,
			output: 128000,
		},
	},
	"gpt-5.6-terra": {
		id: "gpt-5.6-terra",
		family: "gpt-mini",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image", "pdf"],
			output: ["text"],
		},
		limit: {
			context: 1050000,
			input: 922000,
			output: 128000,
		},
	},
	"gpt-5.6-luna": {
		id: "gpt-5.6-luna",
		family: "gpt-nano",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image", "pdf"],
			output: ["text"],
		},
		limit: {
			context: 1050000,
			input: 922000,
			output: 128000,
		},
	},
	"gpt-5.5": {
		id: "gpt-5.5",
		family: "gpt",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image", "pdf"],
			output: ["text"],
		},
		limit: {
			context: 400000,
			input: 272000,
			output: 128000,
		},
	},
	"gpt-6.3-astra": {
		id: "gpt-6.3-astra",
		family: "gpt",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image", "audio"],
			output: ["text"],
		},
		limit: {
			context: 272000,
			output: 128000,
		},
	},
	"gpt-6.2-astra": {
		id: "gpt-6.2-astra",
		family: "gpt",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image"],
			output: ["text"],
		},
		limit: {
			context: 272000,
			output: 128000,
		},
	},
	"gpt-6-astra": {
		id: "gpt-6-astra",
		family: "gpt",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image"],
			output: ["text"],
		},
		limit: {
			context: 272000,
			output: 128000,
		},
	},
	"gpt-5.6-luna-fast": {
		id: "gpt-5.6-luna-fast",
		family: "gpt-mini",
		reasoning: true,
		temperature: false,
		toolCall: true,
		modalities: {
			input: ["text", "image"],
			output: ["text"],
		},
		limit: {
			context: 400000,
			input: 272000,
			output: 128000,
		},
	},
}
