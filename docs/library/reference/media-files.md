# Read a video, recording or PDF after switching models

Name the file and the moment you care about. “At 12.5 seconds the button flickers. Check the next second frame by frame and listen for the click.” Short clips leave room for more frames and their timestamps.

Gemini can read a PDF, audio or video. Across ordinary chats, companions, and scheduled jobs, Antigravity opens the original file directly (including both video frames and audio) unless a custom file rule or read hook requires Rubato's reader. If a batch of file reads returns only text, ask Gemini to open the recording separately.

Codex Astra 6.3 and later can inspect video as timed frames with audio. After a model switch, the new model may still see the discussion but lack the earlier media. Ask it to reopen the original with a compatible reader. For a PDF, you can also supply the page as an image.

If a request is too large despite room in the token count, check the attachments. Encoded files count toward a separate size limit. Ask for a shorter clip or fewer frames, then continue from the saved notes if Rubato opened a new context window.
