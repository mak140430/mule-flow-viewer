"""Installs (or updates) Mule Flow Viewer's local helper in one step, for this user only:

  curl -fsSL <release>/install-helper.py | python3 -                             (macOS, Linux)
  py -c "import urllib.request as u; exec(u.urlopen('<release>/install-helper.py').read())"   (Windows)

It downloads the helper of the same release, checks it against the SHA-256 written in here when the release was
built, puts it in ~/.mule-flow-viewer/helper (replacing an older one), and registers it with the browsers
(install.py). Nothing else is downloaded or changed; no administrator rights. Python 3.8+ and the standard library only.
tools/build_extension.py fills in the three values below.
"""
import hashlib
import io
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

VERSION = "@VERSION@"
ZIP_URL = "@ZIP_URL@"
SHA256 = "@SHA256@"

STATE = os.path.join(os.path.expanduser("~"), ".mule-flow-viewer")
TARGET = os.path.join(STATE, "helper")


def fail(message):
    print(f"Mule Flow Viewer helper: {message}", file=sys.stderr)
    sys.exit(1)


def download(url):
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            return r.read()
    except Exception as e:   # a Python without root certificates (python.org's on macOS, until "Install Certificates")
        curl = shutil.which("curl")
        if not curl:
            fail(f"could not download {url}: {e}")
        r = subprocess.run([curl, "-fsSL", url], capture_output=True)
        if r.returncode != 0:
            fail(f"could not download {url}: {r.stderr.decode('utf-8', 'replace').strip() or e}")
        return r.stdout


def main():
    if sys.version_info < (3, 8):
        fail("Python 3.8 or newer is needed.")
    if "@" in ZIP_URL:
        fail("this copy of the installer was not built for a release.")
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        fail("run it as yourself, not with sudo: the helper is installed for your user only.")
    print(f"Downloading the helper {VERSION}…", flush=True)
    data = download(ZIP_URL)
    if hashlib.sha256(data).hexdigest() != SHA256:
        fail("the download does not match this release (checksum differs): nothing was installed.")
    os.makedirs(STATE, exist_ok=True)
    # unpacked next to its place, then swapped in: never half an old helper and half a new one
    new = tempfile.mkdtemp(prefix="helper-new-", dir=STATE)
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for info in z.infolist():
                parts = info.filename.split("/")[1:]   # the zip's own top folder
                if not parts or not parts[-1] or any(p in ("", ".", "..") for p in parts) or info.filename.startswith("/"):
                    continue
                dest = os.path.realpath(os.path.join(new, *parts))
                # a name with \\ or a drive (Windows) may still point outside: skipped
                if os.path.commonpath([os.path.realpath(new), dest]) != os.path.realpath(new):
                    continue
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with z.open(info) as src, open(dest, "wb") as out:
                    shutil.copyfileobj(src, out)
        if not os.path.isfile(os.path.join(new, "install.py")):
            fail("the download has no install.py: nothing was installed.")
        old = None
        if os.path.isdir(TARGET):
            old = tempfile.mkdtemp(prefix="helper-old-", dir=STATE)
            os.rmdir(old)
            try:
                os.rename(TARGET, old)
            except OSError as e:
                fail(f"could not move the helper you have aside ({e}): it is unchanged. Close what uses it and run the command again.")
        try:
            os.rename(new, TARGET)
        except OSError as e:
            # (Windows: a scanner holding a new file) the old helper goes back, so it keeps working
            if old:
                os.rename(old, TARGET)
            fail(f"could not put the new helper in place ({e}): the one you had is unchanged. Run the command again.")
        new = None
        if old:
            shutil.rmtree(old, ignore_errors=True)
    finally:
        if new:
            shutil.rmtree(new, ignore_errors=True)
    r = subprocess.run([sys.executable, os.path.join(TARGET, "install.py")])
    if r.returncode != 0:
        fail("registering it failed (see above).")
    print(f"Helper {VERSION} installed in {TARGET}. Back in the browser, the setup page ticks it off by itself.")


main()
