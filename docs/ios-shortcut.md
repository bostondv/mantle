# iOS Shortcut: Add to Family Recipes

Sends a recipe link from Safari (or any app that shares a link) to the dashboard, which imports it and opens the draft to review. Nothing is saved until you check it.

You need to be signed in to the dashboard in Safari first. iOS keeps Home Screen web apps and Safari separate, so sign in from Safari, not only from the Home Screen icon.

## Simple: the link only

Works for recipe websites. Instagram, TikTok and YouTube posts need the caption too (below).

1. Open **Shortcuts**, tap **+**, and rename it **Add to Family Recipes**.
2. Tap **(i)**. Turn on **Show in Share Sheet**. Under **Share Sheet Types**, keep **URLs** and add **Safari web pages**. Tap **Done**.
3. Add **URL Encode**. Its input must be **Shortcut Input**.
4. Add **URL**. In its field, type `https://<your-dashboard>/recipes/add?url=` (your dashboard's address, as you open it in Safari), then insert the **URL Encoded Text** variable from step 3 at the end.
5. Add **Open URLs**. Its input is the **URL** from step 4.

## With the caption

Use this for Instagram, TikTok and YouTube posts. Those sites don't give the recipe to the dashboard on their own, so the caption comes from the clipboard.

Before you share, copy the caption: open the post, long-press the caption and tap **Copy**. (Instagram's "Copy caption" menu item isn't always there.)

1. Build the simple Shortcut above, then add these steps before **Open URLs**:
2. Add **Get Clipboard**, then **URL Encode** with its input set to **Clipboard**.
3. Change the **URL** step's text to `https://<your-dashboard>/recipes/add?url=` + **URL Encoded Text** (the link) + `&text=` + **URL Encoded Text 2** (the clipboard).
4. **Open URLs** stays as it was.

If the caption is not on the clipboard, or the post has no readable caption, the dashboard asks you to paste it in the **From a caption** step, with the link already attached.

## Use it

In Safari or the Instagram app, tap **Share**, then **Add to Family Recipes**. The dashboard shows "Reading the recipe" and then opens the draft.
