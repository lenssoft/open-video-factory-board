# Scanning new dependencies

AI video tooling pulls in a lot of third-party code and weights: ComfyUI custom node packs, Python packages, npm
packages, cloned git repos and multi-gigabyte model checkpoints from Hugging Face or elsewhere. Any of them can run code
on your GPU server or your workstation. **Scan every new dependency before you use it**, unless it comes from a vendor you
already trust, and re-scan when its version changes.

## Where to record your scans

Keep your own records in `docs/security-scans.local.md`. It's gitignored, so it can name your machines, paths, tokens
in use and private projects. Add the newest scan at the top, with:

- **Date** and **scope**: what you installed, the exact version or commit, and where it came from.
- **Findings**: what each check below reported and how you judged it.
- **Decision**: approved / approved with conditions / rejected, and when to re-scan.

If you contribute a new workflow template that needs a custom node pack or a model, say in the pull request which
versions you scanned and how. Don't paste your local records into the PR.

## Checklist

Install the dependency into its **own environment** (venv, uv env, separate ComfyUI install or container), and don't
run it on real data until the scan is done. Keep the scanners in a separate environment from the code they scan.

| What | Check | Tools |
|------|-------|-------|
| Python packages (and their transitive deps) | known vulnerabilities | `pip-audit` |
| npm packages | known vulnerabilities | `npm audit` |
| Python and npm code *as installed* | malicious-code heuristics (exfiltration, obfuscation, install hooks, shell-outs) | [`guarddog`](https://github.com/DataDog/guarddog) |
| Installed Python files | files match the wheels' `RECORD` hashes; nothing installed from a direct URL (no `direct_url.json`); review every `.pth` startup hook in `site-packages` | a short script, or `pip show -f` plus `pip hash` |
| Lockfiles | install with locked versions and hashes, wheels only where possible (`uv sync --frozen --no-build`, `pip install --require-hashes --only-binary :all:`) | uv, pip |
| ComfyUI custom nodes | read `__init__.py` and anything that runs at import; look for network calls, `subprocess`, `eval`/`exec`, auto-installers and auto-updaters; pin a commit | git, guarddog on the folder |
| Git repos | an unmodified upstream commit (compare with the official repo); check for git hooks before running anything | git |
| Model weights | prefer `.safetensors`. Pickled weights (`.ckpt`, `.pth`, `.pt`, `.bin`) can run code when loaded: scan them, and load them with `torch.load(weights_only=True)` or convert them to safetensors in an isolated environment | [`picklescan`](https://github.com/mmaitre314/picklescan), `pickletools` |
| Downloads | compare SHA-256 with the hash the host publishes (Hugging Face shows LFS hashes per file); pin the repo commit | `shasum -a 256` |
| Licence | check the code and model licences allow your use (some image models are research-only; see the README's licensing notes) | the repo's LICENSE / model card |

## Running services

If a dependency starts a web UI or API (Gradio, a ComfyUI extension's endpoint, etc.), bind it to your LAN or localhost
only and turn off public share links. The dashboard of this toolkit has no authentication either: keep it on a trusted
network.
