# Set up the microphone and live transcription

Try a short recording in the message box. If Rubato reports no sound, check microphone access for the app and the selected input device. Speak again and wait for the final text before sending. Rubato filters out some previews during silence.

If the microphone works but transcription fails, ask “Which service is my dictation using? Can it connect?” Check the effective live provider, language codes, configuration errors and key sources. Rubato can use its gateway when you have no personal key. A saved key takes priority over the same provider's environment key.

For example, ask to set the dictation languages to Korean and English and leave the chat language alone. The change applies to the next recording. Auto mode favors ElevenLabs on supported clients and can fall back to OpenAI. On macOS, choosing `macos` runs live call transcription on-device with Apple Speech without cloud STT keys or quota (composer dictation still falls back to Auto). Changing the file transcription model alone won't select a different live provider.

If a voice shortcut stopped working after you rotated its token, update the shortcut privately. Rotation invalidates the old token.
