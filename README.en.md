> The runtime is DeepSeek’s official [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). This desktop app is a fork of [MochiNek0/dsh-desktop](https://github.com/MochiNek0/dsh-desktop).

# DSH-tobkiri

Tobkiri’s desktop client opens a local DeepSeek Harness session in a Tauri window. The goal is to let one plugin deliver both a workflow and the interface for it, so users can move from a conversation into tasks such as research or editing.

[日本語](README.md)

## Available today

The desktop client inherited from MochiNek0 displays `dsh web` in the system WebView. DSH handles conversations, model settings, and tool execution. Plugins that support the DSH `web` profile can extend the sidebar and render custom tool results in a conversation.

The app ships a **watchdog** plugin ([`watchdog/`](watchdog/README.md), documented in Japanese). It remembers what you scolded or corrected the agent for, checks every finished task for the same mistake, and when it finds one, sends your original correction back to the agent word for word. Install it from the plugin panel.

## Planned for Tobkiri

- **Plugin interfaces and workflows** — A research plugin could show results on a board and pass the user’s selection to the next step.
- **Operation approvals** — When a plugin requests a file change or an external transfer, a dedicated window will show the target and details. The Rust host will execute the operation the user approves.

## Run locally

Install Rust, Node.js 22.19.0 or later, and the [Tauri 2 prerequisites for your platform](https://v2.tauri.app/start/prerequisites/). On macOS or Linux, use the following commands.

```sh
git clone https://github.com/harupipipipi/DSH-tobkiri.git
cd DSH-tobkiri
npm ci
DSH_HOME="$HOME/.dsh-tobkiri-dev" npm run dev
```

This example stores DSH sessions, settings, and credentials in `~/.dsh-tobkiri-dev`. Omitting `DSH_HOME` uses the DSH default, `~/.dsh`. If DSH is missing, first-time setup needs a network connection to download it.

## License and credits

The desktop client builds on MochiNek0’s MIT-licensed work. Thanks to the DeepSeek Harness contributors for the conversation and plugin runtime. [Desktop client license](LICENSE) · [DeepSeek Harness license](https://github.com/deepseek-ai/deepseek-harness/blob/master/LICENSE)
