# Inhouse

Hand bulk steps of a coding agent's work to a local model, running on the
computer you're working on or on another machine on your Tailscale network. One
command runs one prompt over many files and writes one result each. It comes
with a skill that teaches Claude Code, Codex and opencode when to use it and how
to check the results.

**Status: early and experimental.** Only Ollama has been tested as the model
server. Commands and config may change.

## What it is for

Work that is bulky, splits into separate files, and is much cheaper to check
than to do:

- summarising the changes in a large upstream merge
- sorting logs, test output or static-analysis findings
- mapping a codebase, or checking docs against the code
- drafting repetitive tests and components from short briefs

The agent still does the design, reads what matters and makes the decisions.
Results are drafts from a smaller model: expect mistakes and false alarms.
Inhouse never chooses what to hand off, runs model output or edits your source
files. If the model machine cannot be reached, it stops and tells the agent to
ask you before doing the work itself.

## Install

Needs Node 22.18 or later, and an OpenAI-compatible model server you can reach.
Only Ollama is tested. Others, such as LM Studio, llama.cpp and vLLM, should work
if they need no API key; set `url` to the server's address.

```sh
git clone https://github.com/Elm-Creek/inhouse.git && cd inhouse
npm ci && npm run build && npm link
mkdir -p ~/.config/inhouse && cp config.example.json ~/.config/inhouse/config.json
```

Edit `~/.config/inhouse/config.json` with your machine's address and model, then
run `inhouse models` to check that it can be reached.

To install the skill, link `skill/inhouse` into your agent's skills folder, for
example `~/.claude/skills/inhouse` or `~/.codex/skills/inhouse`.

### Sharing Ollama safely

On the model machine, keep Ollama on its default address, `127.0.0.1:11434`
(no `OLLAMA_HOST=0.0.0.0`), and let Tailscale pass connections through:

```sh
tailscale serve --bg --tcp 11434 tcp://localhost:11434
```

Use the machine's short name or Tailscale IP in `url`. Ollama answers the full
`.ts.net` name with HTTP 403.

### Codex

Codex's default sandbox blocks the network, so `inhouse` reports that it cannot
reach the machine. Approve `inhouse` to run outside the sandbox when Codex asks.
Setting `network_access = true` under `[sandbox_workspace_write]` in
`~/.codex/config.toml` also works, but opens the network to every command, and
the log still cannot be written. Tested with `codex exec` both ways; the approval
prompt in an interactive session has not been tried.

### opencode

opencode finds the skill in `~/.claude/skills`, so it needs no link of its own.
If you restrict its shell permissions, allow `inhouse *`.

## Use

```sh
inhouse run --out .inhouse/summaries --prompt "Summarise this file in two sentences." src/*.ts
inhouse status .inhouse/summaries
```

Rerun the same command to continue an interrupted job. Finished files are
skipped; files whose content, prompt, context, schema or model changed are
redone. `inhouse help` lists every option and exit code.

## Config

`~/.config/inhouse/config.json`, one per computer:

- `endpoints`: each machine's address and the models to offer. `purpose` is
  your own line telling the agent what the model is for. `contextTokens` is how
  much the server will really read, not the model's advertised maximum.
- `allow`: folders outside the current project that Inhouse may read from and
  write to.
- `block`: names, paths or patterns that are never sent. It beats `allow` and
  cannot be overridden on the command line. `acme` matches any file or folder
  with that name, `clients/acme` matches that path at any depth, and
  `~/Code/acme` matches one folder. `*` and `**` work.

## Limits

- **The secret check looks at file names, not contents.** `.env` files, private
  keys and similar are always refused, but a password inside an ordinary source
  file is sent. So is text pasted into a prompt, or a diff saved under another
  name.
- **The folder limits prevent mistakes.** They do not contain an agent that can
  already run any command.
- **Files go to whatever `url` you configure.** Inhouse adds no encryption or
  login of its own, so use a server on your own machine or private network.
- **Results are untrusted.** A valid schema shows the right shape, and a found
  quote shows the line is real. Neither shows that the claim is right.

Each job adds a line to `~/.local/state/inhouse/log.jsonl` with file names, times
and token counts, but no prompts or results. Inhouse sends nothing anywhere
else.

## Upstream merges (experimental)

The skill includes two scripts for a project forked from a starter kit. The
first pass summarises what upstream changed. The second checks your own files
against the few changes that matter, once the agent has picked and worded them.
They need `bash`, `git` and `jq`, and have been tried on two TypeScript
projects. About half the files flagged there were false alarms. They add to a
normal review and do not replace it. See [the skill](skill/inhouse/SKILL.md).

## Develop

`npm test` runs against a stand-in server and needs no model. The tests for the merge
scripts need `git` and `jq`.

## License

Apache 2.0. See [LICENSE](LICENSE).
