#!/usr/bin/env python3
"""git_push.py against a throwaway repository and a bare remote: python3 tools/test_git_push.py"""
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import git_push  # noqa: E402

FAILS = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  {detail}" if not ok and detail else ""))
    if not ok:
        FAILS.append(name)


def g(cwd, *args):
    return subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, check=True).stdout.strip()


with tempfile.TemporaryDirectory() as tmp:
    remote = os.path.join(tmp, "remote.git")
    clone = os.path.join(tmp, "clone")
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", remote], check=True)
    subprocess.run(["git", "clone", "-q", remote, clone], check=True, capture_output=True)
    for k, v in (("user.name", "Test"), ("user.email", "test@example.invalid")):
        g(clone, "config", k, v)
    app = os.path.join(clone, "app")   # the Mule project is a subfolder of the repository
    os.makedirs(os.path.join(app, "src/main/mule"))
    with open(os.path.join(app, "src/main/mule/a.xml"), "w") as f:
        f.write("<mule>\n  <flow name=\"a\"/>\n</mule>\n")
    with open(os.path.join(app, "run.sh"), "w") as f:
        f.write("#!/bin/sh\necho hi\n")
    os.chmod(os.path.join(app, "run.sh"), 0o755)
    with open(os.path.join(app, "gone.txt"), "w") as f:
        f.write("x\n")
    g(clone, "add", "-A")
    g(clone, "commit", "-q", "-m", "start")
    g(clone, "push", "-q", "origin", "main")
    g(clone, "remote", "set-head", "origin", "main")
    main = g(clone, "rev-parse", "HEAD")
    status_before = g(clone, "status", "--porcelain")

    r = git_push.push(app, {"branch": "main", "from": main, "files": {"a": "x"}, "message": "m"})
    check("refuses the default branch", r.get("error") == "stable", r)
    r = git_push.push(app, {"branch": "qa", "from": main, "files": {"a": "x"}, "message": "m"})
    check("refuses a stable name", r.get("error") == "stable", r)
    r = git_push.push(app, {"branch": "release/1.2", "from": main, "files": {"a": "x"}, "message": "m"})
    check("refuses a release branch", r.get("error") == "stable", r)
    r = git_push.push(app, {"branch": "feature/x", "from": main, "files": {"../etc/passwd": "x"}, "message": "m"})
    check("refuses a path outside the project", r.get("error") == "files", r)
    r = git_push.push(app, {"branch": "-f", "from": main, "files": {"a": "x"}, "message": "m"})
    check("refuses an option as a branch", r.get("error") == "branch", r)
    r = git_push.push(app, {"branch": "feature/x", "from": main, "files": {"a": "x"}, "message": " "})
    check("needs a message", r.get("error") == "message", r)

    files = {"src/main/mule/a.xml": "<mule>\n  <flow name=\"a\">\n    <logger/>\n  </flow>\n</mule>\n",
             "src/main/mule/new.xml": "<mule/>\n", "gone.txt": None, "run.sh": "#!/bin/sh\necho bye\n"}
    r = git_push.push(app, {"branch": "feature/x", "from": main, "files": files, "message": "Log in a"})
    check("pushes a new branch", r.get("ok") and r.get("pushed"), r)
    sha = r.get("sha")
    check("remote has it", g(remote, "rev-parse", "refs/heads/feature/x") == sha)
    check("parent is the start", g(clone, "rev-parse", f"{sha}^") == main)
    tree = g(clone, "ls-tree", "-r", "--name-only", sha)
    check("files in the subfolder", "app/src/main/mule/new.xml" in tree and "app/gone.txt" not in tree and "app/src/main/mule/new.xml" in tree, tree)
    check("text as given", g(clone, "show", f"{sha}:app/src/main/mule/a.xml") + "\n" == files["src/main/mule/a.xml"])
    check("mode kept", g(clone, "ls-tree", sha, "app/run.sh").startswith("100755"))
    check("working tree untouched", g(clone, "status", "--porcelain") == status_before and g(clone, "rev-parse", "HEAD") == main)
    check("local branch follows", g(clone, "rev-parse", "refs/heads/feature/x") == sha)
    check("tracking ref follows", g(clone, "rev-parse", "refs/remotes/origin/feature/x") == sha)

    r = git_push.push(app, {"branch": "feature/x", "from": main, "files": {"gone.txt": "y\n"}, "message": "again"})
    check("refuses a branch that moved", r.get("error") == "moved", r)
    r = git_push.push(app, {"branch": "feature/x", "from": sha, "files": {"src/main/mule/new.xml": "<mule/>\n"}, "message": "same"})
    check("nothing new: says so", r.get("error") == "same", r)
    r = git_push.push(app, {"branch": "feature/x", "from": sha, "files": {"src/main/mule/new.xml": "<mule>\n</mule>\n"}, "message": "Second"})
    check("pushes onto an existing branch", r.get("ok") and g(clone, "rev-parse", f"{r['sha']}^") == sha, r)

    # someone else pushes to it: refused, and the branch fetched, so the changes can go on top of it
    other = os.path.join(tmp, "other")
    subprocess.run(["git", "clone", "-q", "-b", "feature/x", remote, other], check=True, capture_output=True)
    g(other, "-c", "user.name=O", "-c", "user.email=o@example.invalid", "commit", "-q", "--allow-empty", "-m", "theirs")
    g(other, "push", "-q", "origin", "feature/x")
    theirs = g(other, "rev-parse", "HEAD")
    r = git_push.push(app, {"branch": "feature/x", "from": r["sha"], "files": {"gone.txt": "z\n"}, "message": "late"})
    check("someone pushed since: refused", r.get("error") == "moved", r)
    check("... and their commit fetched", g(clone, "rev-parse", "refs/remotes/origin/feature/x") == theirs)
    r = git_push.push(app, {"branch": "feature/x", "from": theirs, "files": {"gone.txt": "z\n"}, "message": "on top"})
    check("then pushes on top of it", r.get("ok") and g(clone, "rev-parse", f"{r['sha']}^") == theirs, r)

    # a merge result: two parents
    r2 = git_push.push(app, {"branch": "feature/x-main", "from": main, "merge": r["sha"], "files": {"gone.txt": None}, "message": "Merge"})
    check("merge commit has two parents", r2.get("ok") and len(g(clone, "rev-list", "--parents", "-n", "1", r2["sha"]).split()) == 3, r2)

    g(clone, "checkout", "-q", "feature/x")
    head = g(clone, "rev-parse", "HEAD")
    r = git_push.push(app, {"branch": "feature/x", "from": head, "files": {"gone.txt": "w\n"}, "message": "While checked out"})
    check("checked out: pushed, local branch left", r.get("ok") and r.get("checkedOut") and g(clone, "rev-parse", "HEAD") == head, r)

    # a start the remote does not have: refused for a new branch and for a merge
    g(clone, "checkout", "-q", "main")
    with open(os.path.join(app, "local.txt"), "w") as f:
        f.write("not pushed\n")
    g(clone, "add", "-A")
    g(clone, "commit", "-q", "-m", "local only")
    ahead = g(clone, "rev-parse", "HEAD")
    r = git_push.push(app, {"branch": "feature/z", "from": ahead, "fromName": "main", "files": {"a.txt": "x\n"}, "message": "m"})
    check("new branch from an unpushed commit: refused", r.get("error") == "unpushed" and "main" in r.get("message", ""), r)
    r = git_push.push(app, {"branch": "merge/z", "from": ahead, "merge": sha, "files": {"a.txt": "x\n"}, "message": "m"})
    check("merge onto an unpushed target: refused", r.get("error") == "unpushed", r)
    # a feature branch ahead here (own commits): pushed with them
    g(clone, "checkout", "-q", "-b", "feature/own", main)
    with open(os.path.join(app, "own.txt"), "w") as f:
        f.write("mine\n")
    g(clone, "add", "-A")
    g(clone, "commit", "-q", "-m", "own")
    g(clone, "push", "-q", "origin", f"{main}:refs/heads/feature/own")
    own = g(clone, "rev-parse", "HEAD")
    g(clone, "checkout", "-q", "main")
    r = git_push.push(app, {"branch": "feature/own", "from": own, "files": {"own.txt": "mine too\n"}, "message": "m"})
    check("branch ahead here: fast-forward push", r.get("ok") and g(remote, "rev-parse", f"{r['sha']}^") == own, r)

    r = git_push.push(app, {"branch": "feature/y", "from": "0" * 40, "files": {"a": "x"}, "message": "m"})
    check("unknown start", r.get("error") == "from", r)

    g(clone, "remote", "set-url", "origin", "https://user:secret@github.com/acme/orders.git")
    url = git_push.pr_url(app, "feature/x", "main", "Log in a")
    check("GitHub PR page, no credentials", url == "https://github.com/acme/orders/compare/main...feature/x?expand=1&title=Log%20in%20a", url)

for remote_url, want in [
    ("git@github.com:acme/orders.git", ("github", "https://github.com/acme/orders")),
    ("https://acme@dev.azure.com/acme/Sales/_git/orders-api", ("azure", "https://dev.azure.com/acme/Sales/_git/orders-api")),
    ("git@ssh.dev.azure.com:v3/acme/Sales/orders-api", ("azure", "https://dev.azure.com/acme/Sales/_git/orders-api")),
    ("https://acme.visualstudio.com/Sales/_git/orders-api", ("azure", "https://dev.azure.com/acme/Sales/_git/orders-api")),
    ("git@gitlab.com:acme/team/orders.git", ("gitlab", "https://gitlab.com/acme/team/orders")),
    ("https://x-token-auth:t@bitbucket.org/acme/orders.git", ("bitbucket", "https://bitbucket.org/acme/orders")),
    ("/srv/git/orders", None),
]:
    check(f"web page of {remote_url.split('@')[-1]}", git_push.web_of(remote_url) == want, git_push.web_of(remote_url))

print("all passed" if not FAILS else f"{len(FAILS)} failed")
sys.exit(1 if FAILS else 0)
