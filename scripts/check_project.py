"""
Checks the project folder before you publish it. Run from the project folder:

    python3 scripts/check_project.py

It uses only the Python standard library. It exits with code 1 if anything is wrong,
so it can also run in a continuous-integration pipeline.

Checks:
  1. Required files exist (app, PWA files, tests, docs).
  2. manifest.json is valid JSON, and every icon it lists exists with the right size.
  3. Every file listed in service-worker.js's APP_SHELL exists.
  4. No leftover files from the old project (backups, patches, archives, old names).
  5. The old app name does not appear in the files that users see.
"""
import json
import os
import re
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

REQUIRED = [
    "index.html", "manifest.json", "service-worker.js", "README.md", "LICENSE",
    "css/styles.css", "js/app.js", "js/accounts.js", "js/bank.js", "js/logic.js",
    "js/payments.js", "js/storage.js", "js/upi.js", "js/vendor/qrcode.js",
    "tests/bank.test.js", "tests/logic.test.js", "tests/upi.test.js", "tests/storage.test.js",
    "package.json", ".github/workflows/pages.yml", ".nojekyll", "docs/INSTALL_ANDROID.md",
]

# Files that must not be shipped: old copies, generated archives, and patches already applied.
FORBIDDEN_PATTERNS = [r"\.zip$", r"\.patch$", r"\.backup\.json$", r"^365-days-.*\.(json|csv|html)$"]
FORBIDDEN_DIRS = ["node_modules", ".git"]  # .git is kept only in the repository, not the ZIP

# The old names must not appear in the files users see.
OLD_NAME = re.compile(r"365 Days|My Savings Challenge")
USER_FACING = ["index.html", "manifest.json", "js/logic.js", "css/styles.css"]

problems = []


def fail(msg):
    problems.append(msg)


def png_size(path):
    with open(path, "rb") as f:
        header = f.read(24)
    if header[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    width, height = struct.unpack(">II", header[16:24])
    return width, height


def check_required():
    for rel in REQUIRED:
        if not os.path.exists(os.path.join(ROOT, rel)):
            fail(f"missing required file: {rel}")


def check_manifest():
    path = os.path.join(ROOT, "manifest.json")
    if not os.path.exists(path):
        return
    try:
        with open(path, encoding="utf-8") as f:
            manifest = json.load(f)
    except json.JSONDecodeError as err:
        fail(f"manifest.json is not valid JSON: {err}")
        return
    for key in ("name", "short_name", "start_url", "display", "icons"):
        if key not in manifest:
            fail(f"manifest.json has no '{key}'")
    for icon in manifest.get("icons", []):
        rel = icon.get("src", "")
        full = os.path.join(ROOT, rel)
        if not os.path.exists(full):
            fail(f"manifest icon missing: {rel}")
            continue
        size = png_size(full)
        if size is None:
            fail(f"manifest icon is not a PNG: {rel}")
        elif f"{size[0]}x{size[1]}" != icon.get("sizes"):
            fail(f"{rel} is {size[0]}x{size[1]} but the manifest says {icon.get('sizes')}")


def check_service_worker():
    path = os.path.join(ROOT, "service-worker.js")
    if not os.path.exists(path):
        return
    text = open(path, encoding="utf-8").read()
    match = re.search(r"const APP_SHELL = \[(.*?)\];", text, re.S)
    if not match:
        fail("service-worker.js has no APP_SHELL list")
        return
    for entry in re.findall(r"'([^']+)'", match.group(1)):
        if entry == "./":
            continue
        if not os.path.exists(os.path.join(ROOT, entry)):
            fail(f"APP_SHELL lists a missing file: {entry}")


def check_forbidden():
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in FORBIDDEN_DIRS]
        for name in filenames:
            for pat in FORBIDDEN_PATTERNS:
                if re.search(pat, name):
                    rel = os.path.relpath(os.path.join(dirpath, name), ROOT)
                    fail(f"leftover file should be removed: {rel}")


def check_old_name():
    for rel in USER_FACING:
        path = os.path.join(ROOT, rel)
        if os.path.exists(path) and OLD_NAME.search(open(path, encoding="utf-8").read()):
            fail(f"old app name still appears in {rel}")


def main():
    for fn in (check_required, check_manifest, check_service_worker, check_forbidden, check_old_name):
        fn()
    if problems:
        print("Project check FAILED:")
        for p in problems:
            print(f"  - {p}")
        return 1
    print("Project check passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
