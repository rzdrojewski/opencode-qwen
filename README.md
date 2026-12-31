# opencode-qwen

Run [OpenCode](https://opencode.ai/) on your Mac with Qwen4 35B hosted on a temporary Runpod GPU. This is a launcher. OpenCode and the model are installed or downloaded separately.

## Setup

Use macOS, Node.js 24, Git, OpenSSH and the OpenCode CLI. Check that `node` and `opencode` are on your PATH. Use your own funded Runpod account. Create a restricted API key with `catalog:read`, `pods:read` and `pods:write`.

```bash
git clone https://github.com/rzdrojewski/opencode-qwen.git
cd opencode-qwen
export PATH="$PWD:$PATH"
opencode-qwen --setup-pod
opencode-qwen --list-gpus
```

The launcher stores the token in macOS Keychain. Listing GPUs does not start a Pod. To keep the command available in new terminals, add the absolute checkout directory to PATH in your shell profile.

You need an SSH key pair at `~/.ssh/id_ed25519` and `~/.ssh/id_ed25519.pub`. If neither file exists, run `ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519`. For a passphrase-protected key, load it with `ssh-add ~/.ssh/id_ed25519` before launching. Only the public key goes to the Pod.

## Start a paid session

From a project directory you trust, run one of these commands.

```bash
opencode-qwen             # default 64K context
opencode-qwen --ctx 32K   # smaller context
```

The launcher picks the cheapest eligible NVIDIA GPU available on Secure Cloud (48 GB VRAM minimum, estimated total below $1.20/hour including 150 GB temporary disk). This is a selection filter, not a provider-enforced spending cap. Startup and idle time are billed. Larger context settings can exceed available VRAM.

The [worker image](https://github.com/rzdrojewski/worker-ollama/tree/083329a90978bac1b5678e13592afaff9f691308) downloads [Qwen4 Heretic v3, UD-Q4_K_XL](https://huggingface.co/OS-Software/Qwen4-35B-A3B-Uncensored-Heretic-v3-GGUF) on each fresh Pod. The launcher waits for Ollama, then starts OpenCode. Local ports 18186 and 18187 must be free. Prompts, code context and tool results travel to the remote GPU over SSH. Use approved data and review tool calls, especially with this uncensored model variant.

## Quit and resume

Quit OpenCode normally. The launcher schedules a Runpod stop five minutes later and starts a local cleanup process to delete the stopped Pod. Relaunch from the same directory during the grace period to reuse the GPU and continue the last conversation.

Run `opencode-qwen --status-pod` to check for active launcher Pods. **If your Mac crashes, loses connectivity or the launcher is killed before shutdown is scheduled, the Pod may keep billing.** Check [Runpod Pods](https://console.runpod.io/pods) and terminate your temporary Pod manually if needed. No persistent volume is requested.

## Development

Run `node --test` from the checkout for offline tests with simulated Runpod responses. No API token or GPU is needed.
