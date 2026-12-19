# Fix a voice reply or a live call

First check which direction failed. A voice note you send on Telegram uses the transcription service. A spoken reply uses the companion's voice settings. If text arrived without the audio, check the selected voice and Fish Audio key for that companion. A failed voice reply can leave the text in place.

For a live call, ask “Is Mira ready to take a call? Which voices are available?” Rubato can check the companion, each voice and any ringing or active calls. If the call service is down, check the companion's call connection on the host computer. Each local call bridge needs its own port.

If a call works locally but fails on your phone, check whether the phone can reach the audio service over Tailscale. A working text chat only tests the connection to Rubato. After changing the call settings, hang up and try a new call.
