# Privacy

Last updated 2026-12-24.

VFX Studio runs in your browser. It has no accounts, sign-in, analytics or advertising, and it sets no cookies. What
you build stays on your device unless you send it somewhere yourself.

## What is stored, and where

Everything below lives in your browser's own storage for this site. Clearing the site's data removes all of it.

| What | Where | Why |
|---|---|---|
| The open effect (an autosaved draft) and your saved projects | localStorage | so a reload keeps your work |
| Images, meshes and sounds you import | IndexedDB | an effect can reference them later |
| Your own components | localStorage | so they appear in the Library |
| Panel sizes and layout | localStorage | so the editor looks the way you left it |
| AI assistant settings (provider, model, address) | localStorage | only if you open the AI panel |
| AI API key or token | localStorage, **only if you tick "remember"** | otherwise it is kept in memory and forgotten when you close the tab |

Exports (packs, images, video, engine packages) are files your browser downloads. They are not uploaded anywhere.
The **Share** button also only makes a file; it becomes public when you hand it in yourself on GitHub, together with
your GitHub name, the maker name you typed and any pictures or models you imported into the effect.

## What leaves your device

Only these actions send data, and only when you use them:

- **AI assistant.** When you send a message, the editor calls the AI provider you chose (for example OpenAI,
  Anthropic, Google or OpenRouter, or your own local server) with your key. The request contains your message and a
  description of the open effect, plus images of the preview if you turn on vision. That provider's own privacy
  policy applies. The editor never sends your key to anyone else.
- **Feedback form.** Sending feedback posts the message you typed (and a reply address, if you give one) through
  Web3Forms, which emails it to the developer. Nothing is sent until you press Send.

- **Community library.** Opening the Community tab, or a link to a shared effect, loads the list, previews and effects
  from GitHub, which sees a normal web request (such as your IP address). GitHub's privacy policy applies.

## Hosting

The site is a set of static files. We do not collect, read or keep visitor logs. The hosting server may record
routine technical request data (such as IP address and time) as web servers do; we do not use it.

## Contact

Use the **Feedback** button in the editor. Your message goes straight to the developer's inbox; add an email address
in the form if you want a reply.
