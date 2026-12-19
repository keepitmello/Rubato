# Read a video, recording or PDF after switching models

Name the file and the moment you care about. “At 12.5 seconds the button flickers. Check the next second frame by frame and listen for the click.” Short clips leave room for more frames and their timestamps.

Gemini can read a PDF, audio or video. In a new Gemini chat, Antigravity can open the file directly. If a batch of file reads returns only text, ask Gemini to open the recording separately. Companions and scheduled jobs use Rubato's reader. Older chats can keep that reader too.

Codex Astra 6.3 and later can inspect video as timed frames with audio. After a model switch, the new model may still see the discussion but lack the earlier media. Ask it to reopen the original with a compatible reader. For a PDF, you can also supply the page as an image.

If a request is too large despite room in the token count, check the attachments. Encoded files count toward a separate size limit. Ask for a shorter clip or fewer frames, then continue from the saved notes if Rubato opened a new context window.
