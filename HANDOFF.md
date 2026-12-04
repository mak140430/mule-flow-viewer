# Handoff notes: pitfalls

- The helper starts serve.py with `--token=VALUE` in one argument: a random token can start with `-`, which
  argparse reads as an option, and the server then never starts (intermittent "The server did not start").
- Image export inlines Google Fonts with a 3 s limit: where the font site is blocked or offline, fetches hang
  forever without it. Icons are inlined the same way.
- Properties: keys only a library reads are the library's to define; they mark the app's keys as read but are not
  rows. Names built at run time (`p("crm.entities." ++ name)`) count every key under that prefix as read (lint too).
- Dependency versions can come from the parent pom's `dependencyManagement`: use `resolvedDeps()` in git-host.js.
- Don't run tools/test_helper_protocol.py while tools/e2e_chrome.mjs runs: both start helper servers on the demo
  repository, and the Chrome run's helper viewer then fails to load.
- tools/smoke.mjs and diff-smoke.mjs need a project path; e2e_core's link step needs a page URL that names a file.
- Azure stand-in: pass the API origin with the organization (`http://127.0.0.1:PORT/ORG`).
- Toolbar views (Overview, Checks, Branches, Search, Trace) must not be gated on `!rev`: during a comparison they read
  its newer side (`shownLibFlows()` for its library flows). The canvas is kept while a view is open (`leaveCanvas()`),
  so coming back does not redraw every changed file.
- The XML pane works in comparisons: it shows the newer side of the file the selected element is in; removed
  elements (`was:` ids) are never pointed at.
- Remote search: the first one reads every branch's tree and every distinct file version (an app with 173 branches: 926 requests).
  `adapter.warm()` reads them ahead after opening; GitHub and GitLab stop at 400 files (hourly request limits).
- Chrome's WebCrypto has no 192-bit AES: 24-character keys go through ciphers.js. Mule's Rijndael needs Bouncy Castle
  registered as a provider to make fixtures; with 128-bit blocks it equals AES.
- serve.py's default listen queue (5) drops connections when a client fetches a project's files all at once.
- Never put a <link rel=stylesheet> to another site in a page's head: it holds back the page's scripts until it loads (a stalled Google Fonts kept the viewer blank). theme.js adds the font link.
- `resolveProperty(key, env)` never falls back to another environment's file: a key only in config-prod.yaml has no
  value in qa (it used to show prod's value there, so "missing in qa" was never reported).
- A secret-looking key with a plain value counts as plain text in a secure properties file too.
- tools/store_screenshots.mjs needs the demo repository's remote on a host the viewer does not read itself
  (git.acme.example), so it goes through the helper; its node process does not exit on its own after the last shot.

- Chrome for Testing reads the macOS keychain ("Chrome Safe Storage") at startup: with the login keychain locked it
  hangs silently and pops keychain prompts at the user. Every test launch passes `--use-mock-keychain
  --password-store=basic` (store_screenshots.mjs, e2e_chrome.mjs); keep it on any new launcher.
- Image export (Copy image / PNG / SVG) uses the flow's card on the canvas, else draws the flow just for the image:
  never return silently when the card isn't there.
- DataWeave inputs: a `vars.<key>` input must replace that key of the `vars` input (dw_runner.py filters it out
  before `++`). `++` on objects keeps duplicate keys and `vars.<key>` reads the first, so an outline's `"key": null`
  used to hide the value typed for it.

## Side panel (chrome.sidePanel)
- `sidePanel.open()` only works synchronously inside the click/menu event: after any `await` Chrome throws "may only be called in response to a user gesture". background.js reads the `openIn` setting at worker start and keeps it in memory; a click that wakes a stopped worker still finds it read (tested in Chrome 158).
- Do not use `setPanelBehavior({ openPanelOnActionClick: true })`: then `action.onClicked` never fires and activeTab is not granted, so the panel cannot see the page's URL on hosts outside host_permissions (github.com, self-hosted).
- The panel's documents mark themselves with sessionStorage `mfv.panel` (the window id) so a `panel-target` message from the context menu sends them back to panel.html.
- Tested with Chrome for Testing: Alt+Shift+M via CDP `Input.dispatchKeyEvent` (modifiers 9) runs `_execute_action` like a real click. The test page must be on a host the extension has no permission for (http://localhost:PORT) to prove activeTab works.

## Ask (Claude Code / Codex through the helper)

- No clone: the viewer sends the files with each question (`askContext()` in app.js picks them from what is open; ask.js
  caps them at 200k characters). `tools/ai_runner.py` keeps the tools warm: one `claude -p --input-format stream-json`
  per chat, one shared `codex app-server` (JSON-RPC, a thread per chat). Measured: Claude first words ~0.9 s warm;
  Codex ~5 s on a fresh process (it refreshes the ChatGPT sign-in: `account/read` is done at start for that), ~2 s after.
- Claude: not `--bare` (API key only, no subscription sign-in). `--tools ""`, `--strict-mcp-config`, empty cwd. Another
  model = another process (`--model`); the viewer resends the conversation, which a fresh process gets as history.
- Codex: `-c mcp_servers={}` (the user's MCP servers cost ~4 s at start), `-c features.shell_tool=false`, read-only
  sandbox, `approvalPolicy: never`, effort `low`; server requests (approvals) are answered with an error. `model/list`'s
  isDefault is not the user's own default (config.toml): show "Default" and name the model each answer reports.
- Codex comes from PATH, else the ChatGPT desktop app or the VS Code/Cursor extension (`ai_runner.find_codex`).
- Claude Code's sign-in belongs to the real home folder (keychain): tests that run the helper with another HOME see
  "not signed in". Codex's is ~/.codex (a symlink works).
- markdown.js: never share a global regex between a function and its recursive call (`lastIndex` restarts the outer
  scan: an infinite loop that froze the page). `replaceChildren(null)` appends the text "null".
- The conversation is in localStorage per project until "Clean session"; the open/closed state in sessionStorage.
- Servers carry a stamp of their files' mtimes (servers.json): the helper replaces a server started from older files.
- Feature switches (setup page) are `features` in ~/.mule-flow-viewer/config.json; ai_runner/serve.py read it per request.

## Side panel, continued

- Chrome 158: side panels show up as CDP targets of type "page", and `runtime.getContexts({contextTypes: ['SIDE_PANEL']})`
  gives them windowId -1, so `windowIds` filters never match: followTab() checks any panel and lets the window's own
  panel take the message.
- Right after the click, `tabs.get` can return the tab without its URL for a moment: panelPage retries for 1 s.
- The panel follows tab switches only where Chrome shows the URL (host_permissions: Azure DevOps, GitLab, Bitbucket).
- Updates: with an `onUpdateAvailable` listener Chrome waits for `runtime.reload()`; the worker reloads at once when no
  extension page is open, else the viewer and setup page offer "Update to x".

## Merging (merge.js, merge-view.js) and Ask preloading

- `merge3` is a diff3 over Myers line matches (`matchLines`). `tools/test_merge.mjs` checks it against `git merge-file` on random edits. Like git, edits on adjacent lines conflict; we never merge something git calls a conflict.
- `mergeRevisions` reads only files whose blob ids differ. Adapters expose `ids()`: git-host returns its tree map; dev-server calls `/api/project?rev=&ids=1`, which runs `git ls-tree -r`. An adapter without `ids` gets compared by reading every text, so keep it to small local sources.
- Merge state lives in the address: merge preview `rev=<source> base=<merge base> vs=<target tip> into=<target>`; the result is `rev=MERGED from=<source>` with the same base/vs. Choices are in `sessionStorage mfv.merge.<source>|<target>|<base>`; the route key includes the merge's `version`, so the MERGED project reloads after each choice.
- State class names in the merge view are prefixed `is-` because `.source`, `.resolved` and `.open` are already styled elsewhere.
- "Merge preview into X" vs "All changes since <default>": only the default branch as target counts as "All changes"; otherwise a branch cut from the same point as qa showed "All changes since main" while merging into qa.
- Ask preload (`/api/ai/prime`): while the window is open (even minimized), the files of what is on screen go to the chosen model(s) in one "reply OK" turn, debounced 600 ms; the client skips files it already handed over (per chat|provider|model). The server skips when the chat has seen them (`pending`). A question asked during a preload waits on the chat lock. On ~124k characters, first words went 4.2 s → 1.0 s (Claude Sonnet) and 6.6 s → 2.2 s (Codex; part of that is Codex's first-turn overhead, which the preload also absorbs).

## Effort, edit blocks, kept changes, conflict suggestions (phase 2)

- Effort (Low/Medium/High, pref `ask.effort`, default low): Claude Code takes `--effort` per process, so a new effort is a new process (like a new model; the chat key is `(model, effort)`). Codex takes `effort` per `turn/start`. The preload key includes effort.
- SYSTEM asks for changes as ```` ```edit <path> ```` blocks of `<<<<<<< SEARCH / ======= / >>>>>>> REPLACE` pairs (edits.js). markdown.js hands a fence whose language is `edit` to `opts.edit(path, body, closed)`; the card is drawn only once the fence is closed.
- `applyEdit` matches SEARCH exactly first, then line by line ignoring indentation. It refuses when there's no match or more than one, and strips `N\t` line numbers when every SEARCH line has them. An empty REPLACE removes the lines together with their line break.
- `unifiedDiff` patches are tested with `git apply` (`tools/test_edits.mjs`), including files without a final newline (a NUL-suffixed last line, so "x" and "x\n" differ).
- Kept changes: `createChanges(key)` lives in `sessionStorage mfv.changes.<project>|<branch>` as `{files: {path: {before, after}}, applied: [[editId, path]]}`. `applied` lets a re-rendered answer show "Added" instead of re-applying (which would fail: the text has changed). Discarding a file forgets its ids.
- `rev=CHANGES` (ref = branch) draws the branch with the kept changes on the canvas, through `overlayAdapter` (merge.js). The route key includes the store's version.
- Conflict suggestions: `ask.run()` asks the assistant chosen in the Ask window, in a chat of the merge's own (`merge-<source>-<target>-<base>` prefixes). The prompt has the file with every conflict marked, the three sides of the asked conflict, and each branch's commit subjects since they split (`adapter.log`). It wants a "Why:" line plus one fenced block. A block with markers in it is refused. Suggestions persist with the merge's choices (pending ones are not saved).
- `head.replaceChildren(..., null)` prints "null": filter children first (bit us twice now).

## Pushing and pull requests (phases 3–4)

- Stable branches (`isStableBranch` in edits.js, `STABLE` in git_push.py, and the default branch) never take a push: same regex in both, keep them in step. Keeping a change while on one asks for a feature branch (`chooseWorkBranch`), remembered per view in `sessionStorage mfv.work.<project>|<view>`.
- Clone (tools/git_push.py): the commit is built in a temporary `GIT_INDEX_FILE` from git objects, at the repository top level (index paths are the repository's, not the project subfolder's), then `git push sha:refs/heads/branch` without force. `GIT_TERMINAL_PROMPT=0` so a missing credential fails instead of hanging. Python 3.8: no `str.removesuffix`.
  - Guards: "moved" (the remote tip is not an ancestor of the start; it fetches that branch so the viewer can retry on top), "unpushed" (a new branch or a merge starting on a commit not under `refs/remotes/<remote>`: its PR would carry unpushed commits), "same", identity.
  - A local branch that is behind follows the push (fast-forward); a checked-out one is left alone ("git pull").
- Browser (git-host.js `pushChanges` + each host's `push`): Azure DevOps `POST /pushes` (cookies, else a PAT as Basic `:pat`; 401/203/non-JSON means sign-in not accepted); GitHub git data API (trees keep `mode`, `sha: null` deletes); GitLab `/repository/commits` (no merge commits, and no parent check: only the pre-check guards a moved branch); Bitbucket `/src` form (sha from `Location`). Only Azure DevOps is tested end to end (tools/mock_azure.py `--require-token`); the others by the requests they send. None is verified against the real hosts yet.
  - Tokens: `{site: token}` in `chrome.storage.session`. On the localhost test page (`#remote=<url>&api=<origin>`) there is no `chrome`, so a reload forgets them.
  - `branches()` returns the refs read at load: on "moved", `pushChanges` records the tip it saw, or the retry starts from the old one again.
- Kept changes hold whole texts, so pushing onto a branch that moved would undo what others pushed: `rebaseChanges` reads each file at the tip and three-way merges (`mergeEdit`). `mergeEdit` also takes the longer side when one side's lines are the other's with more before or after (git would conflict); the merge view keeps git's rules.
- Playground keeps carry `source.original` (the script as opened), and are merged the same way: a playground opened on main and kept on a feature branch someone changed would otherwise replace their script.
- A new branch can be renamed in the push bar before its first push; `onPushed` then moves `mfv.work.*` and the pushed record to the new name.
- Without an engine, "Open in playground" still shows (editing and keeping need none); the playground then shows only the script.
- Text view (text-diff.js): builds each file's diff when it nears the screen (IntersectionObserver, 1200px), cuts at 400 lines, and drops the index for one file. "No newline at end of file" shows only under a changed line, or a `-x`/`+x` pair looks identical.
- Route buttons: every view's `active` state is set before the first early return in `route()`; set after, a view that returned early left the previous one lit.

