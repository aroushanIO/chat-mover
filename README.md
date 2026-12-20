<p align="center">
  <img src="docs/img/icon.png" width="72" alt="">
</p>

<h1 align="center">Chat Mover</h1>
<p align="center"><b>Bulk Claude transfers.</b> Take your Claude work to your next AI.</p>
<p align="center">
  Move the Claude conversations you choose to ChatGPT, DeepSeek, open-source AIs or your own database, each as a new chat, in one run.
</p>

<p align="center">
  <b>Chrome Web Store: coming soon</b>
  &nbsp;·&nbsp;
  <a href="https://github.com/aroushanIO/chat-mover/raw/main/docs/chat-mover-extension.zip">Install the early version</a>
  &nbsp;·&nbsp;
  <a href="https://aroushanio.github.io/chat-mover/">Website</a>
  &nbsp;·&nbsp;
  <a href="#research-behind-the-design">Research</a>
</p>

<p align="center">
  <img src="docs/img/hero.png" width="720" alt="Chat Mover: Take your Claude work to your next AI">
</p>

---

## What it does

- **Moves chats in bulk.** Pick the conversations; each becomes its own new chat in the destination, with that conversation as context. One confirmation, then it runs on its own.
- **Builds a plan.** Drag wires from chat types (Coding, Research, Writing…) to destinations. Coding to ChatGPT, research to Qwen, everything archived in Neon, all in one run.
- **Suggests where things should go,** with sources: the best app overall and the best open-source app for each type of chat, from current public leaderboards.
- **Helps you choose what to move.** It asks what matters to you, can ask the new AI what it already knows about you, and recommends chats using Chrome's on-device model. You see what's left out and can add anything back.
- **Shows the cost up front.** Total chats and tokens, what will move, and tokens before → after, before anything is sent.
- **Stays on your computer.** Chats are processed in your browser and sent only to the destination you pick. There is no Chat Mover server.

<p align="center">
  <img src="docs/img/plan-board.png" width="720" alt="Plan board: chat types wired to destinations, with suggestions">
</p>

## Destinations

| Destination | Kind | Notes |
| --- | --- | --- |
| ChatGPT | Hosted AI | |
| DeepSeek | Hosted AI | |
| Qwen | Open-source | chat.qwen.ai |
| Kimi | Open-source | kimi.com |
| GLM | Open-source | chat.z.ai |
| Le Chat | Open-source | Mistral |
| HuggingChat | Open-source | huggingface.co/chat |
| Open WebUI | Self-hosted | Open models on your own computer (e.g. Ollama), default `http://localhost:3000/` |
| Neon | Database | Postgres tables for chats, messages and memory; re-runs update in place |
| JSON / Markdown | Download | |

## Install

Chat Mover is coming soon to the Chrome Web Store. Until then, install the early version directly:

1. **[Download the extension](https://github.com/aroushanIO/chat-mover/raw/main/docs/chat-mover-extension.zip)** and unzip it (or clone this repository).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the **`chat-mover-extension`** folder (or **`extension`** if you cloned the repo): the one with `manifest.json` inside.
4. Pin the icon. Stay signed in to claude.ai and to the AI you're moving to.

## Use

<img src="docs/img/popup.png" width="260" align="right" alt="Popup">

**One click:** open the popup and tap **ChatGPT**, **DeepSeek**, **Neon**, or an open-source AI under **More AIs**. You confirm once (chats, recommended, tokens before → after), then it runs in the background. Click the icon any time for progress, Skip or Stop; the badge shows % done.

**Your plan:** tap **Edit** next to *Your plan*, wire chat types to destinations (or use **Best overall**, **Best open-source**, **Surprise me**), press **Sort my chats** to see counts, then **Run my plan**. Neon goes first, then each AI in turn. Running it again skips chats already moved.

**By hand:** **More options** lists every chat to pick from, plus settings, one-file transfer and downloads.

<br clear="right">

### Settings that matter

| Setting | What it does |
| --- | --- |
| How much of each chat | **Full** sends every message whole, code included. **Medium** (~3k tokens) and **Short** (~1k) keep your first message and the latest replies, and say what was left out. |
| Save tokens | Compact `U:` / `A:` format with its legend in each message; on Short and Medium, long code blocks keep their first and last lines. |
| Recommend what to move | Recommends chats; the rest are listed at the confirm step to add back. Turn off to move everything. |
| Ask the new AI what matters to me | Sends one short question to the destination, at most once a week, and adds its answer to your interests. |
| Read chats | Fast (background read, including artifact content), with a page-scroll backup. |

## What a move produces

Each selected Claude conversation becomes a **new chat containing its conversation as context**, and the new AI is asked for a 2–3 line summary of where you left off. It does not restore native message turns, edit branches, uploaded files or artifacts in the new app (file names are noted; artifact text is included in Full). Memory text is delivered to the new AI; whether it persists depends on that app's own memory settings.

## Research behind the design

Two of my preprints on how agents communicate shaped how Chat Mover packs and sends context.

### 1. Plan once, do the deterministic work in code
**Roushan, A. *From Learned Signals to Reusable Workflows in Multi-Agent Systems*.** Zenodo. [doi:10.5281/zenodo.25174362](https://doi.org/10.5281/zenodo.25174362)

The paper introduces A0, a protocol where agents use an agreed dictionary of operations for compact commands. In a live study of 100 inputs across ten instruction families, a model that planned once per family and delegated execution to A0 got 100 correct versus 79 for direct English, using 1,613 provider-reported tokens versus 9,296. The paper notes that this comparison mixes deterministic execution with plan reuse, and that an equal-execution comparison is still needed.

**Used in Chat Mover:**
- **Plan once.** A whole run, or a whole multi-destination plan, is approved once; after that, every chat follows the same procedure without asking again.
- **Deterministic work stays out of the model.** Reading, sorting into types, trimming, code shortening, token budgeting and routing are all done by the extension's own code, so they cost no model tokens. The model only reads the finished message.
- **Compact encoding.** Chats are sent in a compact `U:` / `A:` format rather than verbose transcripts.

### 2. A new partner doesn't know your shorthand
**Roushan, A. *How Agents Learn Private Languages in Signaling Games*.** Zenodo. [doi:10.5281/zenodo.25174346](https://doi.org/10.5281/zenodo.25174346)

The paper studies whether agents can give meaning to arbitrary symbols from reward feedback, and whether that coordination carries over. In populations of 100 agents, raising training partners from 1 to 40 lifted accuracy with new partners inside the population from 1.81% to 82.07% on familiar instructions, but accuracy across independently trained populations was 1.76%: learned conventions often don't transfer to outsiders.

**Used in Chat Mover:**
- **The dictionary travels with the message.** A new AI is a new partner, so every compact message carries its own one-line legend (`U = me, A = Claude.`) instead of assuming the shorthand is understood.
- **Ask the partner first.** Before sorting, Chat Mover can ask the destination AI what it already knows matters to you, and builds on that shared ground rather than assuming it.

<sub>The study results above are as reported in each paper's record. Token figures in Chat Mover itself are estimates (about 4 characters per token), not provider counts.</sub>

## How it works

```
extension/
  popup.html / popup.js   popup: destinations, plan, progress, confirm
  app.html / app.js       full page and the run engine (also runs in a pinned background tab)
  core.js                 chat parsing, trimming, prompts, plan types and suggestions, Neon SQL
  injectors.js            fills and sends the destination's chat box; reads a chat page by scrolling
  neon.js                 Neon over HTTPS (SQL-over-HTTP), no driver needed
```

- **Reading Claude:** fetches each chat in your signed-in browser through the same endpoints the claude.ai page uses; if that fails, opens the chat in its own window, scrolls up until older messages load, and reads the page.
- **Sending:** opens the destination in its own window, types the message (or attaches a file for long chats), presses send, waits for the reply, and moves on. It paces itself and backs off for 2–20 minutes if a site stops answering. Progress is saved after every chat; **Resume** picks up after a stop.
- **Recommending:** Chrome's built-in Gemini Nano answers YES/NO per chat; without it, a keyword check against your interests is used.
- **Neon:** writes `claude_conversations`, `claude_messages` and `claude_memory`; re-runs replace a chat's messages instead of duplicating them.

## Tests

```bash
cd tests
npm install
npm test
```

Unit tests cover chat parsing (edit branches, artifacts), trimming, payloads, sorting, and Neon SQL against a real Postgres engine (PGlite). The full extension was also tested end to end in Chrome against mock versions of claude.ai, ChatGPT, DeepSeek and a generic chat page (`tests/mock`).

## Status and limits

- Tested against mock pages; **live sites need checking**, especially the open-source chats, whose page layouts are matched with general rules. Each site's selectors are at the top of `extension/core.js` (`TARGETS`, `CLAUDE_PAGE`).
- Reads claude.ai through its internal (non-public) endpoints, which can change. Claude's official export (Settings → Privacy → Export data) is the fallback.
- Automating another site's chat box may conflict with that site's terms. Chat Mover runs only in your own signed-in browser, asks once per run, and paces itself.
- Source: Claude only, for now. Tell me which platform you'd want to move from.

## Author

**Abhishek Roushan** · [abhishekroushan.tech](https://abhishekroushan.tech) · [GitHub](https://github.com/aroushanIO)
