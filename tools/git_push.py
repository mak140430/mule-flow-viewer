"""Pushing changes kept in the viewer (edits.js) as a commit on a feature branch, and the page that opens a pull
request for it. The commit is made from git objects alone, in a temporary index: the working tree, the index and
HEAD of the clone are not touched. git pushes with the user's own credentials, never with force, and never to a
stable branch (main, qa, develop, prod, ...: the same names as edits.js isStableBranch).

push(project, req) with req:
  branch   the branch to push to (new or existing; never a stable one)
  from     the commit the changes start from: the branch's tip, or for a new branch the commit it starts at
  files    {project-relative path: text, or null to delete it}
  message  the commit message
  merge    optional: a second parent (a merge result: from is the target's tip, merge the source's)
-> {ok, sha, branch, pushed, remote, checkedOut} | {ok: false, error, message}
pr_url(project, branch, target, title) -> the code host's page that creates the pull request, or None.
"""
import os
import re
import subprocess
import tempfile
import urllib.parse

STABLE = re.compile(r"^(main|master|trunk|develop|development|dev|int|integration|qa|test|testing|uat|sit|stage|staging"
                    r"|preprod|pre-prod|prod|production|live)$|^releases?[/-]", re.I)
SHA = re.compile(r"^[0-9a-f]{40}$")
ENV = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}   # fail, not wait for a password


def run(project, *args, input=None, env=None, timeout=60):
    """(returncode, stdout, stderr) of git in the project folder."""
    try:
        r = subprocess.run(["git", "-c", "core.quotePath=false", "-C", project, *args], input=input,
                           capture_output=True, timeout=timeout, env=env or ENV)
    except subprocess.TimeoutExpired:
        return 124, "", "git took too long"
    except OSError as e:
        return 127, "", str(e)
    return r.returncode, r.stdout.decode("utf-8", "replace").strip(), r.stderr.decode("utf-8", "replace").strip()


def out(project, *args):
    code, stdout, _ = run(project, *args)
    return stdout if code == 0 else None


def fail(error, message):
    return {"ok": False, "error": error, "message": message}


def default_branch(project):
    d = out(project, "symbolic-ref", "--short", "refs/remotes/origin/HEAD") or ""
    return d[7:] if d.startswith("origin/") else d


def is_stable(project, name):
    return bool(STABLE.search(name)) or name == default_branch(project)


def remote_of(project):
    names = (out(project, "remote") or "").split()
    return "origin" if "origin" in names else (names[0] if names else None)


def safe_path(p):
    return isinstance(p, str) and p and not p.startswith(("/", "-")) and "\\" not in p and \
        not any(part in ("", ".", "..", ".git") for part in p.split("/"))


def push(project, req):
    branch = str(req.get("branch") or "")
    start = str(req.get("from") or "")
    files = req.get("files")
    message = str(req.get("message") or "").strip()
    merge = req.get("merge")
    if run(project, "check-ref-format", "--branch", branch)[0] != 0 or branch.startswith("-"):
        return fail("branch", f"{branch or 'That'} is not a name git takes for a branch.")
    if is_stable(project, branch):
        return fail("stable", f"{branch} is a stable branch: changes go to a feature branch and reach it by a pull request.")
    if not SHA.match(start) or (merge is not None and not SHA.match(str(merge))):
        return fail("from", "The commit the changes start from is not known.")
    if not isinstance(files, dict) or not files or not all(safe_path(p) and (t is None or isinstance(t, str)) for p, t in files.items()):
        return fail("files", "There is nothing to push.")
    if not message:
        return fail("message", "Write what the change does: it is the commit message.")
    for sha in [start] + ([merge] if merge else []):
        if out(project, "cat-file", "-t", sha) != "commit":
            return fail("from", f"{sha[:7]} is not in this clone: fetch it first.")
    prefix = out(project, "rev-parse", "--show-prefix") or ""
    top = out(project, "rev-parse", "--show-toplevel") or project   # index paths are the repository's
    remote = remote_of(project)

    # where the branch is now: on the remote (one may have pushed since), else in this clone
    tip = None
    if remote:
        code, listed, err = run(project, "ls-remote", "--heads", remote, f"refs/heads/{branch}", timeout=60)
        if code != 0:
            return fail("remote", f"Could not reach {remote}: {last_line(err)}")
        tip = listed.split()[0] if listed else None
    else:
        tip = out(project, "rev-parse", "--verify", "-q", f"refs/heads/{branch}^{{commit}}")
    # a branch ahead here (your own commits, not pushed yet) goes with them; one someone else moved does not
    if tip and tip != start and run(project, "merge-base", "--is-ancestor", tip, start)[0] != 0:
        fetch_branch(project, remote, branch)
        return fail("moved", f"{branch} has commits that these changes do not start from (someone pushed to it): "
                             "push again to put them on top.")
    # a new branch, or a merge, starts on a commit the remote has: else the pull request would carry commits of the
    # branch it started from that were never pushed (a local main or qa ahead of the remote's)
    if remote and (not tip or merge) and not out(project, "for-each-ref", "--contains", start, "--count=1",
                                                 "--format=%(refname)", f"refs/remotes/{remote}"):
        name = str(req.get("fromName") or start[:7])
        return fail("unpushed", f"{name} here has commits that are not on {remote}, and the pull request would carry them. "
                                f"Push {name} first, or use {remote}'s.")

    # the commit: the start's tree with the files replaced, in an index of its own
    with tempfile.TemporaryDirectory(prefix="mfv-push-") as tmp:
        env = {**ENV, "GIT_INDEX_FILE": os.path.join(tmp, "index")}
        code, _, err = run(top, "read-tree", start, env=env)
        if code != 0:
            return fail("git", last_line(err))
        modes = {}
        listing = out(top, "ls-tree", "-r", "-z", "--full-tree", start, "--", *[prefix + p for p in files]) or ""
        for entry in listing.split("\0"):
            if "\t" in entry:
                meta, path = entry.split("\t", 1)
                modes[path] = meta.split()[0]
        for path, text in sorted(files.items()):
            full = prefix + path
            if text is None:
                code, _, err = run(top, "update-index", "--force-remove", "--", full, env=env)
            else:
                code, blob, err = run(project, "hash-object", "-w", "--stdin", input=text.encode("utf-8"))
                if code == 0:
                    code, _, err = run(top, "update-index", "--add", "--cacheinfo", f"{modes.get(full, '100644')},{blob},{full}", env=env)
            if code != 0:
                return fail("git", f"{path}: {last_line(err)}")
        code, tree, err = run(top, "write-tree", env=env)
        if code != 0:
            return fail("git", last_line(err))
    if not merge and tree == out(project, "rev-parse", f"{start}^{{tree}}"):
        return fail("same", "These changes are already on the branch: there is nothing new to push.")
    parents = ["-p", start] + (["-p", merge] if merge else [])
    code, sha, err = run(project, "commit-tree", tree, *parents, "-m", message)
    if code != 0:
        if "identity" in err or "user.email" in err or "user.name" in err:
            return fail("identity", "git does not know who you are: set user.name and user.email (git config --global), then push again.")
        return fail("git", last_line(err))

    pushed = False
    if remote:
        code, _, err = run(project, "push", "--porcelain", remote, f"{sha}:refs/heads/{branch}", timeout=180)
        if code != 0:
            if "non-fast-forward" in err or "rejected" in err or "fetch first" in err:
                fetch_branch(project, remote, branch)
                return fail("moved", f"{branch} moved on {remote} while pushing: push again to put the changes on top.")
            if "denied" in err.lower() or "protected" in err.lower() or "authentication" in err.lower() or "could not read" in err.lower():
                return fail("denied", f"{remote} refused the push: {last_line(err)}")
            return fail("push", last_line(err))
        pushed = True
        run(project, "update-ref", f"refs/remotes/{remote}/{branch}", sha)
    # the branch in this clone follows, unless it is checked out: its working tree stays as it is (git pull brings it)
    current = out(project, "branch", "--show-current") or ""
    local = out(project, "rev-parse", "--verify", "-q", f"refs/heads/{branch}^{{commit}}")
    checked_out = current == branch
    if not checked_out and (local is None or local == start or run(project, "merge-base", "--is-ancestor", local, sha)[0] == 0):
        run(project, "update-ref", f"refs/heads/{branch}", sha, *([local] if local else []))
        if pushed and local is None:
            run(project, "branch", f"--set-upstream-to={remote}/{branch}", branch)
    return {"ok": True, "sha": sha, "branch": branch, "pushed": pushed, "remote": remote, "checkedOut": checked_out}


def fetch_branch(project, remote, branch):
    """The branch as the remote has it now, into its remote-tracking ref: where the changes go on top of."""
    if remote:
        run(project, "fetch", "--quiet", "--no-tags", remote, f"+refs/heads/{branch}:refs/remotes/{remote}/{branch}", timeout=120)


def last_line(err):
    lines = [l for l in (err or "").splitlines() if l.strip() and not l.startswith("hint:")]
    return re.sub(r"https?://[^@\s/]+@", "https://", lines[-1]) if lines else "git failed"   # no credentials in a URL


# ------------------------------------------------------------------ pull requests


def web_of(url):
    """(host kind, https base of the repository) for a remote URL, without any credentials in it; None when unknown."""
    url = (url or "").strip()
    m = re.match(r"^(?:ssh://)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](.+?)(?:\.git)?/?$", url) if not url.startswith("http") else None
    if url.startswith("http"):
        u = urllib.parse.urlparse(url)
        host, path = u.hostname or "", re.sub(r"\.git$", "", u.path.strip("/"))
    elif m:
        host, path = m.group(1), m.group(2)
    else:
        return None
    host = host.lower()
    if host == "ssh.dev.azure.com" or host.startswith("vs-ssh."):
        # v3/org/project/repo
        parts = path.split("/")
        if parts and parts[0] == "v3":
            parts = parts[1:]
        if len(parts) == 3:
            return "azure", f"https://dev.azure.com/{parts[0]}/{parts[1]}/_git/{parts[2]}"
        return None
    if host == "dev.azure.com" or host.endswith(".visualstudio.com"):
        parts = path.split("/")
        if "_git" in parts:
            i = parts.index("_git")
            if host == "dev.azure.com":
                return "azure", f"https://dev.azure.com/{'/'.join(parts[:i])}/_git/{parts[i + 1]}"
            org = host.split(".")[0]
            return "azure", f"https://dev.azure.com/{org}/{'/'.join(parts[:i])}/_git/{parts[i + 1]}"
        return None
    if "github" in host:
        return "github", f"https://{host}/{path}"
    if "bitbucket" in host:
        return "bitbucket", f"https://{host}/{path}"
    if "gitlab" in host:
        return "gitlab", f"https://{host}/{path}"
    return None


def pr_url(project, branch, target, title=""):
    remote = remote_of(project)
    web = web_of(out(project, "remote", "get-url", remote) if remote else None)
    if not web:
        return None
    kind, base = web
    q = urllib.parse.quote
    if kind == "github":
        return f"{base}/compare/{q(target, safe='/')}...{q(branch, safe='/')}?expand=1" + (f"&title={q(title)}" if title else "")
    if kind == "azure":
        return f"{base}/pullrequestcreate?sourceRef={q(branch, safe='')}&targetRef={q(target, safe='')}"
    if kind == "gitlab":
        return (f"{base}/-/merge_requests/new?merge_request%5Bsource_branch%5D={q(branch, safe='')}"
                f"&merge_request%5Btarget_branch%5D={q(target, safe='')}" + (f"&merge_request%5Btitle%5D={q(title)}" if title else ""))
    if kind == "bitbucket":
        return f"{base}/pull-requests/new?source={q(branch, safe='')}&dest={q(target, safe='')}"
    return None
