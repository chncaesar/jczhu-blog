---
title: "opencode-plugin-memory 0.9: Antigravity can now read your memory"
description: "Since 0.8.1, Google Antigravity can read the same approved memories as OpenCode, and background cleanup no longer trips over itself."
pubDate: 2026-12-09
product: opencode-plugin-memory
---

`opencode-plugin-memory` gives your AI coding assistant a memory that you control. The assistant can suggest something worth remembering, but nothing is saved until you approve it. Approval is a normal pull request: you read it, you merge it, and only then does the memory count.

Two things have changed since 0.8.1.

## Antigravity can read your memory

If you also use Google Antigravity, it can now see the same memories as OpenCode. When a new conversation starts, it gets a short list of what you have already approved, and it can look up the details when it needs them.

This support is read-only. Antigravity can use your memory but cannot add to it or change it, so the approval step stays with you. Reading never slows the start of a conversation.

## Quieter housekeeping

While you work, the plugin checks in the background for memories that repeat each other or disagree. Your personal memory and your project memory used to be checked at the same time, and they sometimes got in each other's way. That produced a confusing "previous call still running" message.

Now the two checks take turns. If one is busy, the other waits and tries again a little later, with no error message.

## Try it

Follow the [user guide](https://chncaesar.github.io/opencode-plugin-memory/getting-started.html) and start using it! 


Found a bug, or have an idea? Issues are very welcome.

- Guide: https://chncaesar.github.io/opencode-plugin-memory/
- Repo and issues: https://github.com/chncaesar/opencode-plugin-memory
