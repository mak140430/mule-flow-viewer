# Mule Flow Viewer

A Chrome extension that shows Mule 4 projects the way Anypoint Studio draws them, straight from Azure DevOps,
GitHub, GitLab or Bitbucket. Open a repository, a file, a branch or a pull request, click the extension's button, and
you get the flows, their history, what a change affects, and the app's endpoints, errors and properties per
environment. You don't need a clone, Studio or Maven.

![Flows with the XML of the selected lines](store/screenshots/1-flows.png)

- [Install](#install)
- [Open a project](#open-a-project)
- [What it shows](#what-it-shows)
- [The local helper (optional)](#the-local-helper-optional)
- [Privacy and security](#privacy-and-security)
- [Development](#development)

## Install

**From a release:** download `mule-flow-viewer-<version>.zip` from
[Releases](https://github.com/mak140430/mule-flow-viewer/releases) and unzip it. Then, in Chrome:
1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `extension` folder.

Edge, Brave and other Chromium browsers work the same way.

**From source:** `python3 tools/build_extension.py`, then load `dist/mule-flow-viewer/extension` the same way.

When it's installed, a short setup guide opens. For the four code hosts, nothing else is needed.

On Azure DevOps, GitLab and Bitbucket repository pages an arrow sits on the right edge: it slides the viewer in over
the page, as wide as you drag its edge (double-click it for the whole page). GitHub gets it once you allow it in the
settings; the settings also turn it off.

## Open a project

1. Go to a Mule project's page on Azure DevOps, GitHub, GitLab or Bitbucket. Any page works: the repository, a
   file, a branch, a commit or a pull request.
2. Click the extension's button, press **Alt+Shift+M**, or right-click the page and choose **Open in Mule Flow Viewer**.

The viewer opens in a new tab:
- **Page:** it shows the branch the page shows, and the file and lines it points at.
- **Pull request:** it opens as a merge preview of the source branch into the target.
- **Sign-in:** it reads the repository with the browser's existing sign-in. GitHub is the exception: its API
  ignores browser sign-ins, so it asks once for a read-only token.

**Moving around:**
- **⌘K** (Ctrl+K) opens a palette with flows, files, branches, tags and commands. You can also paste a link
  from any code host into it.
- **Find flow** in the sidebar searches flow names and the text of every file.
- Links are shareable: the address holds the file, flow, selection, comparison and view.

## What it shows

### Flows

Every flow, sub-flow, scope, router and error handler, with Studio's icons.
- **Details:** click a component to see its settings, `${...}` values for the selected environment (**Env** in the
  toolbar), and its DataWeave.
- **Flow references:** click one to jump to its target.
- **Callers:** `← N` on a flow lists what calls it: flow references, APIkit routes and `lookup()` calls.
- **Shared libraries:** flows in a shared library (a `mule-plugin` dependency) are read from the library's own
  repository, at the version the pom.xml uses.

**XML** in the toolbar shows the file under the canvas, linked both ways: select lines and their elements are
highlighted; click an element and its lines are marked.

### History and pull requests

![A branch's merge preview with a conflicting change](store/screenshots/2-merge-preview.png)

**History** opens a bar where you pick a branch and a commit, or **All changes since main** (what a pull request
shows).
- **Canvas:** only changed flows show. Added elements are marked `+`, removed `−` and changed `~`.
- **Scripts and properties:** a transform counts as changed when its `.dwl` file changes, and an element counts as
  changed when a property it reads changes value.
- **Conflicts:** in a merge preview, elements the other branch changed differently are ringed in red.
- **Merging:** pick the branch to merge into ("into" in the History bar). Conflicts lists every file both branches changed in the same place, with both sides; choose one, both, or edit it. "After the merge" shows the target as it would be, on the canvas. Choices stay in the browser tab until you push the result to a new branch (see below). **Suggest** asks Claude Code or Codex how to resolve a conflict, with its reason; you use, edit or dismiss it; **Use all suggestions** takes every one shown.
- **Branch tasks:** ask in Ask, for example *create a branch from feature/123-qa, pull latest qa, resolve conflicts and push it*. The viewer does it itself, without a model: a card names the new branch (change it if you like), then **Start** opens the merge of qa into feature/123-qa with a suggested fix for each conflict. You review, and **Push** puts the merge on the new branch only; feature/123-qa and qa are not touched, and stable branches never take a push. *Create a new branch from qa* starts an empty branch your edits are kept for. **Ask instead** sends the words to the assistant as a question. A request that reads like a branch task but is not worded as one gets a hint under the question, with words that run; click them to use them.
- **Diagrams in Ask:** a ```mermaid block in an answer (a flowchart, a sequence of calls) is drawn as a diagram, with its text a click away. **PNG** saves it as an image. The [Mermaid](https://mermaid.js.org) library ships with the extension and loads only when a diagram appears.
- **Editing the XML:** **Edit** in the XML pane turns it into an editor. What you type is kept as a change of the feature branch (picked or named first on a stable branch) once it parses, and the canvas shows the branch with it as you go; XML that doesn't parse says why and is not kept. As you type it suggests element names (the project's own, and every operation of the connectors the file declares), attributes, configuration names after `config-ref="`, flow names in a flow reference, and property keys after `${`: Enter or Tab takes one, Ctrl+Space asks. With **AI suggestions** on (and the helper with Claude Code or Codex), stopping at the end of a line shows a suggestion in grey: Tab takes it, Esc or typing drops it. It uses the quickest model and your own plan.
- **Connectors:** **Connectors** in the toolbar opens a panel of every connector's operations and sources. Drag an operation onto a step (it goes right after it) or onto a flow (it goes last, before the error handling); drag a source onto the canvas for a new flow. It adds the connector's namespace, a global configuration when the project has none of that kind, and the dependency in the pom, all as changes to review before a push. The connector catalog doesn't say every connector's Maven group: where the viewer has to guess it, it says so.
- **Connecting a new configuration:** when a drop adds a configuration of a common connector (HTTP, Database, SFTP, FTP, File, Email, JMS, VM, Salesforce, Web Service), a card asks for its connection. Each value goes into the app's property files as `${key}`, the same in each environment's file for you to change per environment; passwords and tokens become `${secure::key}` and are never written: the card says which secure keys to add. Other connectors get a note to fill the connection in the XML.
- **MUnit test for a flow:** **MUnit test** in a flow's panel writes a starting test into the file's suite (`src/test/munit/<file>-test-suite.xml`, made when missing): every call the flow makes to another system mocked (into the flows it calls), an HTTP or API flow started with an event, and its result checked. MUnit is added to the pom when missing (munit-runner, munit-tools, the munit-maven-plugin). The mocks return empty values: fill in what each should return.
- **Before a push:** Changes checks the branch with your changes as it checks the app, and lists only the problems your changes bring: a configuration or flow that is not there, a file that does not parse, a property read but defined nowhere or missing in an environment, a connector used without its pom dependency. Each links to where it is. It does not stop the push.
- **Reviewing a pull request:** opened from a pull request's page, **Review** in the History bar asks Claude Code or Codex for comments on what the pull request adds or changes. Each comment is tied to its step on the canvas (marked there), can be edited, and is posted to the pull request only when you click its **Post**; **Dismiss** drops it. Posting needs a token that can comment (asked for the first time, kept for the browser session only). GitHub and GitLab take line comments only on lines in the diff: elsewhere the comment goes on the pull request, naming its line.
- **Chores in every app:** ask in Ask, for example *bump http connector to latest in all apps* or *add a correlation-ID logger to every flow in all apps*. The viewer does it without a model: **Prepare** reads each of the owner's Mule apps from its default branch and shows the change for each as a diff (apps that need none are listed apart). Each app's **Push** puts its change on a new branch of its own repository, with a link to open its pull request; stable branches never take a push. Without *in all apps*, it is this app only.
- **Other repositories in Ask:** on a code host, type `@` (or click **+ Repo**) to tag another repository of the same owner. Its flows, properties and pom go with each question, with a map of how it and this app call each other. Use it when you know which apps a flow goes through; when you don't, the Overview's **Services** tab finds them.
- **Changes from Ask or the Playground:** ask for a change and the answer comes as edits you can **Add to changes**; a script edited in the Playground goes back the same way. On a stable branch (main, develop, qa, prod, release/…) you first pick or name a feature branch: nothing is ever pushed to a stable branch. **Changes** lists them as diffs, copies them as a patch, or shows the branch with them on the canvas. They stay in this browser session until pushed or discarded.
- **Push and pull request:** **Push** makes one commit of the kept changes (or of a merge result, with both parents) on the feature branch, then **Create pull request** opens your code host's own page for it, filled in. If someone pushed to that branch meanwhile, your changes go on top of theirs; a change to the same lines is refused rather than overwritten.
  - From a clone (the helper), the commit is made with your own git and credentials. Your working copy is not touched.
  - From a code host's page, it goes through the host's API with no clone. Azure DevOps uses your sign-in where it allows; otherwise, and on GitHub, GitLab and Bitbucket, it asks for a token with write access. The token is kept for this browser session only and sent only to that host.
- **Text:** every change of the comparison as text, file by file. Long diffs are built as you scroll and cut to their first 400 lines; the index filters and jumps between files.
- **Details:** a changed element shows its attribute, script and XML diffs.
- **This file:** limits the commits to the open file. ▶ replays them one by one.
- **Release notes:** the comparison as Markdown: flows, scripts, properties, library upgrades and commits.

**Element history:** with the XML open, the selected element's lines get a button such as
`3 changes · 2 branches`. It lists the branches where that element differs and the commits that changed it.

**Colour** rings every element by when it last changed, or by who changed it.

### Impact of a change

![Entry points a branch reaches, and the properties it adds](store/screenshots/6-impact.png)

**Impact** (in the History bar) lists the entry points that run something the comparison changes, following flow
references, APIkit routes, error handlers and library flows:
- HTTP listeners
- each APIkit resource
- schedules
- other listeners

It also lists:
- properties the change adds or starts reading, and the environments that lack them
- dependency version changes
- changed global configurations

### Branches side by side

![Branches side by side](store/screenshots/3-branches.png)

**Branches** puts one branch per column and one row per element or property value that differs, each compared with
the first column. It shows whether a change has reached qa, preprod or main. Click a cell to open that
comparison.

### Overview: entry points, calls and properties

![Entry points with the errors each can return](store/screenshots/7-entry-points.png)

**Overview** in the toolbar has three tabs:
- **Entry points:** every HTTP path, APIkit resource, schedule and listener. Open one to see:
  - the errors that can reach it
  - which handlers take each error, in order
  - the HTTP status it answers with
- **Calls:** each connector configuration the app uses to reach other systems, with its settings resolved for the
  selected environment, and the operations that use it.
- **Properties:** every key in each environment.

![Properties in each environment](store/screenshots/8-properties.png)

The Properties tab flags four kinds of key:
- read, but defined in no file
- missing in some environments
- a secret kept in plain text
- defined, but nothing reads it

On a code host, two more tabs:
- **Libraries:** every shared library of the organization, the version each app uses, and which apps are behind.
- **Services:** the owner's apps as one system. It reads every repository's listeners, APIkit resources and HTTP
  requests (no AI), matches each request to the app that serves it by host, property names and path, and draws the
  scenario: from one entry point, or this app, or all apps. Calls it can't match are outside systems. **Ask about it**
  hands the map and only the flows involved to Ask, for a walk-through of the whole scenario.

### Checks

![Checks](store/screenshots/9-checks.png)

**Checks** lists what is worth a second look, and marks errors and warnings on the canvas:
- calls to flows or configurations that don't exist
- missing DataWeave files
- secrets in XML or in plain property files
- loggers that write whole payloads
- entry points without error handling
- hard-coded hosts
- requests on Mule's default timeout
- flows and properties nothing uses

**Trace** (in a flow's details) lists every step as Mule runs it, into the flows it calls, with the variables each
step sets and reads. A variable read before anything sets it is flagged.

### DataWeave

![A transform run with its MUnit test's inputs](store/screenshots/4-dataweave.png)

With the [local helper](#the-local-helper-optional) and the
[DataWeave CLI](https://github.com/mulesoft/data-weave-cli), every script has a **Run** block.
- **Inputs from MUnit tests:** pick a test. The flow runs from the test's event up to the script, using its mocks.
- **Editing:** edit the script or the inputs and run again. **Live** reruns after every change.
- **Comparisons:** a changed transform runs both versions on the same inputs and compares the outputs.
- **Playground** in the toolbar is a full page for your own scripts. They can import the project's modules and read
  its properties. A script opened from the project can be edited there and added to changes (see above), with or without
  the DataWeave CLI.

![The Playground](store/screenshots/5-playground.png)

### Images

A flow's details have **Copy image**, **PNG** and **SVG**, drawn exactly as on the canvas, for documents and
tickets.

### Secure properties

The key button next to **Env** takes the key for the project's `<secure-properties:config>`. Encrypted `![...]` values
are then decrypted in the page, and DataWeave runs receive them like any other property. Supported algorithms:
- AES (16-, 24- and 32-character keys)
- Rijndael
- Blowfish
- DES
- DESede

All four modes work (CBC, CFB, ECB and OFB), with or without random IVs. Rarer algorithms are reported rather than
guessed.

### Search every branch

In ⌘K, type text and choose **Search every branch**. It shows every matching line on every branch, grouped by file,
with the branches that have it.

**A tour:** the first time, a small card offers a short tour of the viewer's parts; **No thanks** and it never comes back. It is in ⌘K as **Tour of the viewer** any time.

## The local helper (optional)

The helper is a small Python program on your computer that Chrome talks to directly. It's needed for two things:
- **Running DataWeave** (Run blocks, MUnit inputs, output comparison, the Playground). This uses MuleSoft's
  [DataWeave CLI](https://github.com/mulesoft/data-weave-cli), which runs only as a program, not in a web page.
- **Self-hosted servers** (GitHub Enterprise, your own GitLab or Bitbucket, others), which it opens from your clones.
- **Ask** (Claude Code or Codex, if you have them) and pushing from your clone with your own git.

To install it, you need [Python 3.8+](https://www.python.org/downloads/) and [git](https://git-scm.com/downloads).
Then run one command (the setup guide shows it, with this extension's version in it):

```bash
curl -fsSL https://github.com/mak140430/mule-flow-viewer/releases/download/v<version>/install-helper.py | python3 -
```

On Windows: `py -c "import urllib.request as u; exec(u.urlopen('<same url>').read())"`. It downloads that release's
helper, checks it against the SHA-256 written into the installer when the release was built, puts it in
`~/.mule-flow-viewer/helper` and registers it for your user only (no admin rights). Run it again to update.

From an unzipped release or a source checkout, `python3 helper/install.py` does the same with the files there
(`py helper\install.py` on Windows; run it again if you move the folder).
- `--check` shows what it found.
- `--uninstall` removes it.

The setup guide (on the extension's options page) checks each step for you.

## Privacy and security

- **Your code:** it goes only between your browser and your code host. Nothing is sent to the authors or anyone
  else, and nothing is collected.
- **Connections:** the extension's pages can connect only to the four code hosts, Google Fonts and your own computer.
  This is enforced by the manifest's content security policy.
- **The secure-properties key:** it stays in the browser tab and is forgotten when the tab closes.
  - The page refuses any request that leaves your computer if its address, headers or body contains the key or a
    decrypted value.
  - Decrypted values go only to the local DataWeave engine.
- **GitHub token:** it's kept in the extension's storage and sent only to `api.github.com`.
- **Tokens for pushing:** asked for only when a push needs one, kept in memory for this browser session
  (`chrome.storage.session`), and sent only to the host it is for.
- **The helper's server:** it listens on `127.0.0.1` only, with a random token. It refuses other `Host` names and
  stops after 30 idle minutes.

The full policy is in [store/privacy-policy.md](store/privacy-policy.md).

## Development

```bash
python3 tools/serve.py --project /path/to/mule-app    # then open http://127.0.0.1:5178/viewer/
python3 tools/build_extension.py                      # dist/: the extension, the helper and the release zips
```

| Path | What's there |
|---|---|
| `src/core/` | Host-neutral: XML parser, flow model, renderer, diff, checks, impact, overview, DataWeave runner, ciphers |
| `src/adapters/` | Where files come from: one small file per code host on top of `git-host.js`, plus the local server and folder |
| `viewer/` | The viewer page |
| `extension/` | The extension's own files: manifest, toolbar button, setup page |
| `helper/` | The local helper (native messaging) and its installer |
| `icon-packs/`, `catalog/` | Studio and connector icons and connector metadata, made by `tools/extract_icon_pack.py` |
| `tools/` | Build, demo project, screenshots and tests |

Tests:

```bash
node tools/test_secure.mjs                                   # secure properties against values from Mule's own encrypter
python3 tools/test_helper.py                                 # clone matching for each code host
node tools/test_locate_pr.mjs                                # branches and files from page links
node tools/test_merge.mjs                                    # three-way merge against git merge-file
node tools/test_edits.mjs                                    # edit blocks, patches (git apply), kept changes onto a moved branch
node tools/test_xml_editor.mjs                               # what the XML editor suggests as you type
node tools/test_branch_task.mjs                              # branch tasks read from an Ask question
node tools/test_connectors.mjs                               # a connector dropped on the canvas: element, namespace, config, pom
node tools/test_service_map.mjs                              # the owner's apps as one system: routes, calls, matches, scenarios
python3 tools/test_git_push.py                               # pushing from a clone: guards, modes, merges, working tree untouched
node tools/test_host_push.mjs <clone>                        # pushing through Azure DevOps (tools/mock_azure.py), GitHub, GitLab, Bitbucket
node tools/e2e_core.mjs <server> <token> <page url>          # every feature against tools/serve.py
node tools/e2e_chrome.mjs <chrome> <clones folder> <page url> # the built extension in a throwaway Chrome profile
```

Screenshots come from a made-up project:
1. `python3 tools/demo/make_demo_repo.py <folder>/orders-api` creates it.
2. `node tools/store_screenshots.mjs <chrome> <folder>/orders-api store/screenshots` takes them.

Publishing to the Chrome Web Store: [store/listing.md](store/listing.md). Notes on known pitfalls are in
[HANDOFF.md](HANDOFF.md).

---

MIT licensed (see [LICENSE](LICENSE)), except the icons in `icon-packs/mulesoft/`, which are MuleSoft's. Not
affiliated with or endorsed by MuleSoft or Salesforce. Mule, MuleSoft and Anypoint are trademarks of Salesforce, Inc.
Without the `icon-packs/mulesoft/` folder, the viewer uses its own built-in icons.
`viewer/vendor/mermaid.min.js` is Mermaid 12.4.1 as published on npm (MIT, see `viewer/vendor/mermaid.LICENSE`).
