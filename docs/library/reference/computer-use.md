# Let Rubato operate a desktop app

For a Mac or Windows app, describe the window and the result you want. “Open the print dialog, check the paper size and close it without printing.” Rubato can use Cua Driver when the job needs the app's own controls.

You can combine a website and an app in one request. Try “Find the invoice in my work browser and enter the total in the accounting app. Stop before saving.” The browser agent handles the website. The desktop worker handles the app.

Ask whether the driver is installed, running and able to see the active desktop. On macOS, commands run by Rubato and clicks made by Cua Driver use different permissions. Grant Accessibility and Screen Recording to Cua Driver itself when macOS asks.

If the driver can click but can't show a screenshot, check screen capture separately. Follow the reported restart step if the driver needs to pick up a new permission. Check again in **Permissions & Computer Use**. If the status still points to an inactive desktop, return to the signed-in desktop before retrying.
