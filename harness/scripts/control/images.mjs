import {
  imageGenSettingsStatus,
  updateImageGenSettings,
  VALID_DEFAULT_IMAGE_MODELS,
} from '../../pi-runtime/features/media-tools/src/imagegen/credentials.js';

export const domains = {
  images: {
    description: 'Image generation default model (GPT-Image-2.6 or Nano Banana 3) and OpenAI/Gemini API keys. Keys are masked in output.',
    operations: {
      save: 'Set defaultModel ("gpt" | "nano-banana-3"), openaiApiKey and/or geminiApiKey via $file/$env. Pass null to clear a saved key.',
    },
    async show(ctx) {
      return {
        values: imageGenSettingsStatus({ env: ctx.env }),
        choices: { defaultModel: [...VALID_DEFAULT_IMAGE_MODELS] },
      };
    },
    async change(ctx, operation, input) {
      if (operation !== 'save') throw new Error(`Unknown images operation: ${operation}`);
      return updateImageGenSettings(input, { env: ctx.env });
    },
  },
};
