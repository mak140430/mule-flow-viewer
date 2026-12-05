"""Questions about the open Mule project, answered by the AI coding tools already signed in on this machine (Claude
Code's `claude`, OpenAI's `codex`), with no clone: the viewer sends the files that matter as text with each question.

Neither tool gets to do anything but answer: they run in an empty folder, without MCP servers or shell, Claude Code
with none of its tools, Codex in its read-only sandbox, and keep no session history on disk. They stay running
between questions, because starting one costs seconds before the model even begins:
- Claude Code: one `claude -p` process per chat, fed questions as stream-json.
- Codex: one `codex app-server` process for every chat (a thread each); it signs in once, when it starts.
The viewer opens a chat (warm) when its Ask window opens, so the first question does not wait for that either, and
hands it the files of what is on screen (prime) before any question: the model has read them, and the provider has
them cached, by the time the developer asks.

Events streamed back, one JSON object per line:
  {"type": "start", "model"}            the chat is ready (first question of a process or thread only)
  {"type": "text", "text"}              the next piece of the answer
  {"type": "done", "ms"}                the answer is complete
  {"type": "error", "message"}
"""
import glob
import hashlib
import json
import os
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import time

IDLE = 600            # a chat (and an unused Codex) stops after this many seconds without a question
MAX_CHATS = 4         # Claude Code processes kept running
MAX_FILES_CHARS = 600_000
CHAT_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
MODEL_ID = re.compile(r"^[\w.:\[\]-]{0,80}$")
CLAUDE_MODELS = [{"id": "", "name": "Default"}, {"id": "opus", "name": "Opus"}, {"id": "sonnet", "name": "Sonnet"},
                 {"id": "haiku", "name": "Haiku"}]
EFFORTS = ("low", "medium", "high")
DEFAULT_EFFORT = "low"   # explaining code needs little deliberation: an answer in seconds instead of a minute

SYSTEM = """You help a developer understand a MuleSoft 4 application in Mule Flow Viewer, a viewer of its repository.
The project's files come with the questions inside <file path="..."> tags, at the version the developer is looking at;
each line starts with its line number and a tab (never copy those numbers into code you show). Answer from these files.
If what you need is not in them, say which file, flow or property would tell.
Explain what happens at run time: what starts a flow, what each step does, what it calls, where errors go.
Name flows, processors, properties and DataWeave variables as the files do, and point to places as path:line
(for example src/main/mule/orders.xml:42). Be concise: short paragraphs, lists and code blocks in Markdown.
When a flow's path, a sequence of calls or how flows connect is easier to follow as a picture, add a ```mermaid
block (flowchart or sequenceDiagram): it is drawn as a diagram. Quote labels with ":" or "/" in them ("POST /orders").
You cannot run anything or change files yourself. When asked to make, fix or suggest a change, write each change as an
edit block, which the developer can apply with one click:
```edit path/of/the/file.xml
<<<<<<< SEARCH
the lines as they are in the file now, exactly (indentation too, no line numbers), enough of them to be unique
=======
the lines to put in their place
>>>>>>> REPLACE
```
One block per file; several SEARCH/REPLACE pairs may follow each other in it. For a new file, leave SEARCH empty.
Before the blocks, say in a sentence or two what the change does. Keep the XML valid and the file's style."""

NEW_GROUP = {"start_new_session": True} if os.name != "nt" else {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}


CONFIG = os.path.join(os.path.expanduser("~"), ".mule-flow-viewer", "config.json")


def feature_on(name):
    """The helper's switches (setup page): dw, claude, codex; on unless switched off."""
    try:
        with open(CONFIG, encoding="utf-8") as f:
            return (json.load(f).get("features") or {}).get(name, True) is not False
    except (OSError, ValueError):
        return True


def numbered(text):
    return "\n".join(f"{i}\t{line}" for i, line in enumerate(text.split("\n"), 1))


def find_claude():
    home = os.path.expanduser("~")
    return shutil.which("claude") or next((p for p in (os.path.join(home, ".local", "bin", "claude"),
                                                       os.path.join(home, ".claude", "local", "claude")) if os.path.isfile(p)), None)


def find_codex():
    """On PATH, else the one the ChatGPT desktop app or the Codex extension for VS Code / Cursor carries."""
    found = shutil.which("codex")
    if found:
        return found
    home = os.path.expanduser("~")
    exe = "codex.exe" if os.name == "nt" else "codex"
    candidates = ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
                  os.path.join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex")]
    for editor in (".vscode", ".cursor", ".windsurf"):
        candidates += sorted(glob.glob(os.path.join(home, editor, "extensions", "openai.chatgpt-*", "bin", "*", exe)),
                             key=os.path.getmtime, reverse=True)
    return next((p for p in candidates if os.path.isfile(p) and os.access(p, os.X_OK)), None)


def version_of(exe):
    try:
        out = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=20).stdout
        return (re.search(r"\d+\.\d+[\w.-]*", out) or [""])[0]
    except (OSError, subprocess.SubprocessError):
        return ""


def tools():
    """What the setup page shows: {claude: version | None, codex: version | None}."""
    return {name: (version_of(exe) if exe else None) for name, exe in (("claude", find_claude()), ("codex", find_codex()))}


PRIME = "These are the files the developer's next questions will be about. Read them; answer nothing yet. Reply with only: OK"


def digest(text):
    return hashlib.sha1(text.encode("utf-8", "replace")).hexdigest()


def unsent(sent, req):
    """Whether req has a file this conversation has not seen (as compose would send it)."""
    return any(str(f.get("path") or "") and len(str(f.get("text") or "")) <= MAX_FILES_CHARS
               and sent.get(str(f["path"])) != digest(str(f.get("text") or "")) for f in req.get("files") or [])


def compose(sent, fresh, req):
    """The message for one question: the files this conversation has not seen yet (sent: path -> hash of what it saw),
    and for a new conversation, the project and the chat so far."""
    parts = []
    project = req.get("project") or {}
    if fresh and project:
        where = " ".join(x for x in (project.get("name"), f"(branch {project['branch']})" if project.get("branch") else "") if x)
        parts.append(f"The project: {where}.")
    budget = MAX_FILES_CHARS
    left_out = []
    for f in req.get("files") or []:
        path, text = str(f.get("path") or ""), str(f.get("text") or "")
        seen = digest(text)
        if not path or sent.get(path) == seen:
            continue
        if len(text) > budget:
            left_out.append(path)
            continue
        budget -= len(text)
        sent[path] = seen
        parts.append(f'<file path="{path}">\n{numbered(text)}\n</file>')
    if left_out:
        # said, so the answer does not guess at files it never saw
        shown = ", ".join(left_out[:20]) + (f" and {len(left_out) - 20} more" if len(left_out) > 20 else "")
        parts.append(f"(Not sent, too much in one question: {shown}. Ask the developer for them if they matter.)")
    if fresh and req.get("history"):
        turns = "\n\n".join(f"{'Developer' if t.get('role') == 'user' else 'You'}: {t.get('text') or ''}" for t in req["history"][-20:])
        parts.append(f"Earlier in this conversation:\n\n{turns}")
    parts.append(str(req.get("text") or ""))
    return "\n\n".join(parts)


def _end(proc):
    try:
        proc.stdin.close()
    except OSError:
        pass
    try:
        proc.terminate()
        proc.wait(timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        proc.kill()


# ------------------------------------------------------------------ Claude Code

def effort_of(req):
    e = req.get("effort") or DEFAULT_EFFORT
    return e if e in EFFORTS else DEFAULT_EFFORT


class ClaudeChat:
    def __init__(self, proc, model):
        self.proc = proc
        self.model = model        # (--model, --effort) it was started with ('' model: the user's default)
        self.lock = threading.Lock()
        self.sent = {}
        self.used = time.monotonic()
        self.fresh = True


class Claude:
    id, name = "claude", "Claude Code"
    signed_out = "Claude Code is not signed in on this computer. Run `claude` in a terminal once and sign in."

    def __init__(self, root):
        self.exe = find_claude()
        self.root = root
        self.chats = {}
        self.lock = threading.Lock()

    def models(self):
        return CLAUDE_MODELS

    def _start(self, model):
        model, effort = model
        args = [self.exe, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                "--include-partial-messages", "--tools", "", "--strict-mcp-config", "--setting-sources", "user",
                "--no-session-persistence", "--system-prompt-file", os.path.join(self.root, "system.txt"),
                "--effort", effort, *(["--model", model] if model else [])]
        return subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                cwd=os.path.join(self.root, "work"), text=True, encoding="utf-8", bufsize=1, **NEW_GROUP)

    def _chat(self, chat_id, model):
        """The chat's process; another model or effort is another process (the viewer sends the conversation so far).
        model: (model, effort)."""
        with self.lock:
            chat = self.chats.get(chat_id)
            if chat and chat.proc.poll() is None and chat.model == model:
                return chat
            if chat:
                _end(self.chats.pop(chat_id).proc)
            while len(self.chats) >= MAX_CHATS:   # the least recently used makes room
                _end(self.chats.pop(min(self.chats, key=lambda k: self.chats[k].used)).proc)
            chat = self.chats[chat_id] = ClaudeChat(self._start(model), model)
            return chat

    def warm(self, chat_id, req):
        self._chat(chat_id, (req.get("model") or "", effort_of(req)))

    def pending(self, chat_id, req):
        chat = self.chats.get(chat_id)
        same = chat and chat.proc.poll() is None and chat.model == (req.get("model") or "", effort_of(req))
        return unsent(chat.sent if same else {}, req)

    def stop(self, chat_id):
        with self.lock:
            chat = self.chats.pop(chat_id, None)
        if chat:
            _end(chat.proc)

    def _drop(self, chat_id, chat):
        with self.lock:
            if self.chats.get(chat_id) is chat:
                del self.chats[chat_id]
        _end(chat.proc)

    def reap(self):
        with self.lock:
            idle = [k for k, c in self.chats.items() if time.monotonic() - c.used > IDLE or c.proc.poll() is not None]
            gone = [self.chats.pop(k) for k in idle]
        for c in gone:
            _end(c.proc)

    def close(self):
        for chat_id in list(self.chats):
            self.stop(chat_id)

    def ask(self, chat_id, req):
        chat = self._chat(chat_id, (req.get("model") or "", effort_of(req)))
        with chat.lock:
            chat.used = time.monotonic()
            message = compose(chat.sent, chat.fresh, req)
            chat.fresh = False
            t0 = time.monotonic()
            try:
                chat.proc.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": message}}) + "\n")
                chat.proc.stdin.flush()
            except OSError:
                yield {"type": "error", "message": self._failure(chat)}
                self._drop(chat_id, chat)
                return
            for line in chat.proc.stdout:
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                kind = ev.get("type")
                if kind == "system" and ev.get("subtype") == "init":
                    yield {"type": "start", "model": ev.get("model") or ""}
                elif kind == "stream_event":
                    e = ev.get("event") or {}
                    delta = e.get("delta") or {}
                    if e.get("type") == "content_block_delta" and delta.get("type") == "text_delta":
                        yield {"type": "text", "text": delta.get("text") or ""}
                elif kind == "result":
                    chat.used = time.monotonic()
                    if ev.get("is_error"):
                        result = ev.get("result") or ""
                        yield {"type": "error", "message": self.signed_out if re.search(r"log ?in|auth", result, re.I) else result or "Claude Code could not answer."}
                    else:
                        yield {"type": "done", "ms": round((time.monotonic() - t0) * 1000)}
                    return
            # the process ended mid-answer (signed out, crashed, stopped)
            yield {"type": "error", "message": self._failure(chat)}
        self._drop(chat_id, chat)

    def _failure(self, chat):
        try:
            chat.proc.wait(timeout=2)
            err = (chat.proc.stderr.read() or "").strip()
        except (OSError, subprocess.TimeoutExpired, ValueError):
            err = ""
        if re.search(r"log ?in|auth|credential|api key", err, re.I):
            return self.signed_out
        return err.splitlines()[-1] if err else "Claude Code stopped before answering."


# ------------------------------------------------------------------ Codex

class CodexChat:
    def __init__(self):
        self.lock = threading.Lock()
        self.thread = None
        self.default = ""         # the model the thread started with (the user's Codex default)
        self.model = ""           # the one it uses now
        self.turn = None
        self.sent = {}
        self.used = time.monotonic()
        self.fresh = True


class Codex:
    """One `codex app-server` (JSON-RPC over stdio) for every chat: a reader thread hands replies to the request
    waiting for them and notifications to the chat (thread) they belong to."""
    id, name = "codex", "Codex"
    signed_out = "Codex is not signed in on this computer. Run `codex` in a terminal once and sign in with ChatGPT."

    def __init__(self, root):
        self.exe = find_codex()
        self.root = root
        self.proc = None
        self.lock = threading.Lock()      # starting the process
        self.write_lock = threading.Lock()
        self.n = 0
        self.replies = {}                 # request id -> Queue for its reply
        self.events = {}                  # thread id -> Queue of its notifications
        self.chats = {}
        self.used = time.monotonic()
        self.problem = None               # why it cannot answer (signed out), once known
        self.model_list = None

    # -------------------------------------------------- the process

    def _running(self):
        with self.lock:
            if self.proc and self.proc.poll() is None:
                return
            self.chats.clear()
            self.problem = None
            self.model_list = None
            args = [self.exe, "app-server", "-c", "mcp_servers={}", "-c", "features.shell_tool=false"]
            self.proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                         cwd=os.path.join(self.root, "work"), text=True, encoding="utf-8", bufsize=1, **NEW_GROUP)
            threading.Thread(target=self._read, args=(self.proc,), daemon=True).start()
            try:
                self._call("initialize", {"clientInfo": {"name": "mule-flow-viewer", "title": "Mule Flow Viewer", "version": "0.2.0"}})
                self._send({"method": "initialized", "params": {}})
                # signs in (refreshes the ChatGPT token): seconds, so here and not in the first question
                account = self._call("account/read", {}, timeout=60)
            except (RuntimeError, OSError):
                _end(self.proc)
                self.proc = None
                raise
            if not (account or {}).get("account"):
                self.problem = self.signed_out

    def _send(self, msg):
        with self.write_lock:
            self.proc.stdin.write(json.dumps(msg) + "\n")
            self.proc.stdin.flush()

    def _call(self, method, params, timeout=30):
        with self.write_lock:
            self.n += 1
            rid = self.n
            box = self.replies[rid] = queue.Queue()
        self._send({"id": rid, "method": method, "params": params})
        try:
            reply = box.get(timeout=timeout)
        except queue.Empty:
            raise RuntimeError(f"Codex did not answer {method} in {timeout} s.")
        finally:
            self.replies.pop(rid, None)
        if "error" in reply:
            raise RuntimeError((reply["error"] or {}).get("message") or f"Codex refused {method}.")
        return reply.get("result")

    def _read(self, proc):
        for line in proc.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if "id" in msg and "method" not in msg:
                box = self.replies.get(msg["id"])
                if box:
                    box.put(msg)
            elif "id" in msg:
                # it asks for approval or input: nothing here grants anything
                self._send({"id": msg["id"], "error": {"code": -32601, "message": "Not available in Mule Flow Viewer."}})
            else:
                thread = (msg.get("params") or {}).get("threadId")
                if thread in self.events:
                    self.events[thread].put(msg)
        for box in list(self.events.values()):
            box.put(None)                 # the process ended

    # -------------------------------------------------- chats

    def _chat(self, chat_id):
        self._running()
        if self.problem:
            raise RuntimeError(self.problem)
        chat = self.chats.setdefault(chat_id, CodexChat())
        with chat.lock:
            if not chat.thread:
                r = self._call("thread/start", {"cwd": os.path.join(self.root, "work"), "sandbox": "read-only",
                                                "approvalPolicy": "never", "ephemeral": True, "developerInstructions": SYSTEM})
                chat.thread = r["thread"]["id"]
                chat.default = chat.model = r.get("model") or ""
                self.events[chat.thread] = queue.Queue()
        return chat

    def models(self):
        """The models this account offers (known once the process runs), the default first."""
        if self.model_list is None and self.proc and self.proc.poll() is None and not self.problem:
            try:
                data = (self._call("model/list", {}) or {}).get("data") or []
                shown = [m for m in data if not m.get("hidden")]
                # "Default" is the user's own (config.toml), which need not be the catalogue's: each answer names its model
                self.model_list = [{"id": "", "name": "Default"}] + [
                    {"id": m.get("id") or m.get("model"), "name": m.get("displayName") or m.get("id")} for m in shown]
            except (RuntimeError, OSError):
                pass
        return self.model_list or [{"id": "", "name": "Default"}]

    def warm(self, chat_id, req):
        self._chat(chat_id)

    def pending(self, chat_id, req):
        chat = self.chats.get(chat_id)
        return unsent(chat.sent if chat else {}, req)

    def stop(self, chat_id):
        chat = self.chats.get(chat_id)
        if chat and chat.turn and self.proc and self.proc.poll() is None:
            try:
                self._call("turn/interrupt", {"threadId": chat.thread, "turnId": chat.turn}, timeout=5)
            except (RuntimeError, OSError):
                pass

    def reap(self):
        if self.proc and self.proc.poll() is None and time.monotonic() - self.used > IDLE:
            self.close()

    def close(self):
        with self.lock:
            if self.proc:
                _end(self.proc)
            self.proc = None
            self.chats.clear()
            self.events.clear()

    def ask(self, chat_id, req):
        self.used = time.monotonic()
        try:
            chat = self._chat(chat_id)
        except (RuntimeError, OSError) as e:
            yield {"type": "error", "message": str(e)}
            return
        with chat.lock:
            box = self.events[chat.thread]
            while not box.empty():
                box.get_nowait()          # what an interrupted answer left behind
            # a model picked for this question stays the thread's until another is (none picked: its default)
            want = req.get("model") or chat.default
            switch = {"model": want} if want and want != chat.model else {}
            chat.model = want or chat.model
            yield {"type": "start", "model": chat.model}
            message = compose(chat.sent, chat.fresh, req)
            chat.fresh = False
            t0 = time.monotonic()
            try:
                r = self._call("turn/start", {"threadId": chat.thread, "effort": effort_of(req), **switch,
                                              "input": [{"type": "text", "text": message}]})
            except (RuntimeError, OSError) as e:
                yield {"type": "error", "message": str(e)}
                return
            chat.turn = r["turn"]["id"]
            streamed = False
            try:
                while True:
                    try:
                        msg = box.get(timeout=300)
                    except queue.Empty:
                        yield {"type": "error", "message": "Codex stopped answering."}
                        return
                    if msg is None:
                        yield {"type": "error", "message": "Codex stopped before answering."}
                        return
                    method, params = msg.get("method"), msg.get("params") or {}
                    if params.get("turnId", chat.turn) != chat.turn and method != "turn/completed":
                        continue
                    if method == "item/agentMessage/delta":
                        streamed = True
                        yield {"type": "text", "text": params.get("delta") or ""}
                    elif method == "item/completed" and not streamed and (params.get("item") or {}).get("type") == "agentMessage":
                        yield {"type": "text", "text": params["item"].get("text") or ""}
                    elif method == "error" and not params.get("willRetry"):
                        yield {"type": "error", "message": ((params.get("error") or {}).get("message")) or "Codex could not answer."}
                        return
                    elif method == "turn/completed" and (params.get("turn") or {}).get("id") == chat.turn:
                        turn = params["turn"]
                        if turn.get("error"):
                            yield {"type": "error", "message": turn["error"].get("message") or "Codex could not answer."}
                        else:
                            yield {"type": "done", "ms": round((time.monotonic() - t0) * 1000)}
                        return
            finally:
                chat.turn = None
                chat.used = self.used = time.monotonic()


# ------------------------------------------------------------------ both

class Assistant:
    def __init__(self):
        self.root = tempfile.mkdtemp(prefix="mule-flow-viewer-ai-")
        with open(os.path.join(self.root, "system.txt"), "w", encoding="utf-8") as f:
            f.write(SYSTEM)
        os.makedirs(os.path.join(self.root, "work"))
        self.providers = {p.id: p for p in (Claude(self.root), Codex(self.root))}
        self.versions = {}
        threading.Thread(target=self._reap, daemon=True).start()

    def info(self):
        out = []
        for p in self.providers.values():
            if p.exe and p.id not in self.versions:
                self.versions[p.id] = version_of(p.exe)
            if not feature_on(p.id):
                continue          # switched off on the setup page
            out.append({"id": p.id, "name": p.name, "installed": bool(p.exe), "version": self.versions.get(p.id, ""),
                        "models": p.models() if p.exe else []})
        return {"providers": out}

    def _provider(self, req):
        p = self.providers.get(req.get("provider") or "claude")
        ok = (p and p.exe and feature_on(p.id) and CHAT_ID.match(req.get("chat") or "") and MODEL_ID.match(str(req.get("model") or ""))
              and (req.get("effort") or "low") in EFFORTS)
        return p if ok else None

    def warm(self, req):
        """Starts the chat; {ok, models}: Codex knows which models the account offers once it runs."""
        p = self._provider(req)
        if not p:
            return {"ok": False}
        try:
            p.warm(req["chat"], req)
        except (RuntimeError, OSError) as e:
            return {"ok": False, "message": str(e)}
        return {"ok": True, "models": p.models()}

    def prime(self, req):
        """Hands the chat the files of what is on screen before any question about them: {ok, primed, ms}.
        A question asked meanwhile waits for it (the chat's lock) and then finds the files read."""
        p = self._provider(req)
        if not p:
            return {"ok": False}
        if not p.pending(req["chat"], req):
            return {"ok": True, "primed": False}
        t0, problem = time.monotonic(), None
        for ev in p.ask(req["chat"], {**req, "text": PRIME}):   # read to the end: the chat's lock is let go there
            if ev["type"] == "error":
                problem = ev["message"]
        if problem:
            return {"ok": False, "message": problem}
        return {"ok": True, "primed": True, "ms": round((time.monotonic() - t0) * 1000)}

    def stop(self, req):
        p = self._provider(req)
        if p:
            p.stop(req["chat"])

    def ask(self, req):
        """Yields the events of one answer. req: {provider, chat, model, effort, text, files: [{path, text}], history: [{role, text}], project}."""
        p = self._provider(req)
        if not p:
            yield {"type": "error", "message": "That assistant is not installed on this computer."}
            return
        yield from p.ask(req["chat"], req)

    def close(self):
        for p in self.providers.values():
            p.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def _reap(self):
        while True:
            time.sleep(30)
            for p in self.providers.values():
                p.reap()
