#!/usr/bin/env python3
"""Make the local Executor's apps match the declared set, idempotently.

Run by the `executor-apply` launchd agent at login and whenever a rebuild
changes its plist (the declaration's store path is in it). It waits for the
`executor` agent's server, then for each declared app that is missing:

  {"name": N, "mcp": URL}       imports the remote MCP server as an OAuth/public app
  {"name": N, "source": DIR}    creates the app from DIR and deploys it

A source app is redeployed when DIR's content hash differs from the last
deploy's (stamp in ~/.local/state/executor-apply/). An app that exists but is
no longer declared is reported, never deleted: its linked accounts would go
with it.

Usage: apply.py EXECUTOR_BIN DECLARATION.json [PRIVATE_DECLARATION.json]
The private file is optional and read only if present (employer-internal apps
stay out of the repo and the nix store).
"""
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

WAIT_SECONDS = 180
DATA_DIR = os.environ.get("EXECUTOR_DATA_DIR") or os.path.expanduser("~/.executor/v2/cli")
STATE_DIR = os.path.expanduser("~/.local/state/executor-apply")


def log(msg):
    print(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {msg}", flush=True)


def server():
    """(url, password) of the running server, waiting for the launchd agent to bring it up."""
    deadline = time.time() + WAIT_SECONDS
    last = "no server.json yet"
    while time.time() < deadline:
        try:
            with open(os.path.join(DATA_DIR, "server.json")) as f:
                reg = json.load(f)
            with urllib.request.urlopen(f"{reg['url']}/api/service", timeout=5) as r:
                if r.status == 200:
                    return reg["url"], reg["password"]
                last = f"GET /api/service -> {r.status}"
        except (OSError, ValueError, KeyError, urllib.error.URLError) as e:
            last = f"{type(e).__name__}: {e}"
        time.sleep(2)
    sys.exit(f"executor server not ready after {WAIT_SECONDS}s ({last}); is the executor server running? (macOS: ~/.local/state/executor/launchd.err.log)")


def cli(binary, url, password, *args):
    env = {**os.environ, "EXECUTOR_API_KEY": password}
    env.pop("EXECUTOR_HOST", None)
    p = subprocess.run([binary, "apps", *args, "--host", url], env=env, capture_output=True, text=True)
    if p.returncode != 0:
        raise RuntimeError(f"executor apps {' '.join(args)} exited {p.returncode}\nstdout: {p.stdout}\nstderr: {p.stderr}")
    return json.loads(p.stdout)


def import_mcp(url, password, name, mcp_url):
    body = json.dumps({"source": {"kind": "mcp", "name": name, "url": mcp_url}}).encode()
    req = urllib.request.Request(
        f"{url}/dashboard/api/apps/import",
        data=body,
        method="POST",
        headers={"authorization": f"Bearer {password}", "content-type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"POST /dashboard/api/apps/import {name} -> {e.code}: {e.read().decode(errors='replace')}")


def tree_hash(path):
    h = hashlib.sha256()
    for root, dirs, files in sorted(os.walk(path)):
        dirs.sort()
        for name in sorted(files):
            full = os.path.join(root, name)
            h.update(os.path.relpath(full, path).encode() + b"\0")
            with open(full, "rb") as f:
                h.update(f.read() + b"\0")
    return h.hexdigest()


def declared(paths):
    apps = []
    for path in paths:
        if not os.path.exists(path):
            continue
        base = os.path.dirname(os.path.abspath(path))
        with open(path) as f:
            for app in json.load(f)["apps"]:
                if "source" in app:
                    app = {**app, "source": os.path.join(base, app["source"])}
                apps.append(app)
    return apps


def main():
    binary, *declarations = sys.argv[1:]
    url, password = server()
    existing = {a["slug"]: a for a in cli(binary, url, password, "list")}
    os.makedirs(STATE_DIR, exist_ok=True)
    failed = 0
    wanted = declared(declarations)
    for app in wanted:
        name = app["name"]
        try:
            if "mcp" in app:
                if name in existing:
                    log(f"{name}: present ({existing[name]['id']})")
                    continue
                made = import_mcp(url, password, name, app["mcp"])
                log(f"{name}: imported {made.get('id')} from {app['mcp']}")
                continue
            digest = tree_hash(app["source"])
            stamp = os.path.join(STATE_DIR, f"{name}.source")
            if name not in existing:
                existing[name] = cli(binary, url, password, "create", "--name", name, "--files", app["source"])
                log(f"{name}: created {existing[name]['id']}")
            elif os.path.exists(stamp) and open(stamp).read() == digest:
                log(f"{name}: present ({existing[name]['id']}), source unchanged")
                continue
            out = cli(binary, url, password, "deploy", "--app", existing[name]["id"], "--files", app["source"], "--message", f"dotfiles {digest[:12]}")
            with open(stamp, "w") as f:
                f.write(digest)
            log(f"{name}: deployed {out.get('app', {}).get('activeVersion')} (source {digest[:12]})")
        except RuntimeError as e:
            failed += 1
            log(f"{name}: FAILED {e}")
    names = {a["name"] for a in wanted}
    for slug, app in existing.items():
        if slug not in names and slug != "executor":
            log(f"{slug}: exists but is not declared; left in place ({app['id']})")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
