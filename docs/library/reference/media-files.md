# Send a large video or reopen a recording or PDF after switching models

Name the file and the moment you care about. “At 12.5 seconds the button flickers. Check the next second frame by frame and listen for the click.” Short clips leave room for more frames and their timestamps.

## Sending a video

Attach the original. You don't need to shrink it to 50 MB for the model. The agent can open the file, skim the recording, then inspect a short section at full resolution. A video upload and a model request have separate size limits.

When the desktop app can give the agent a path on the same computer, it skips the upload. Keep the file there if you want to ask about it later. From a phone or another computer, Rubato transfers the video to the computer running the chat.

With both apps updated, you can send videos up to 2 GiB even through a relay. If the connection drops, retry the same attachment without closing the app. Rubato can resume from the last confirmed chunk while the upload authorization is valid. If you still see a 50 MB limit, check the version on the computer running the chat as well as the sending device.

On a phone, use Photo Library to send the original. To save data, choose **Attach Compressed Video** instead. This makes a smaller copy without changing the original.

## Reading the file again

Gemini can read a PDF, audio or video. Across ordinary chats, companions, and scheduled jobs, Antigravity opens the original file directly (including both video frames and audio) unless a custom file rule or read hook requires Rubato's reader. If a batch of file reads returns only text, ask Gemini to open the recording separately.

Codex Astra 6.3 and later can inspect video as timed frames with audio. After a model switch, the new model may still see the discussion but lack the earlier media. Ask it to reopen the original with a compatible reader. For a PDF, you can also supply the page as an image.

If a request is too large despite room in the token count, check the attachments. Encoded files count toward a separate size limit. Ask for a shorter clip or fewer frames, then continue from the saved notes if Rubato opened a new context window.
