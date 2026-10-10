#!/usr/bin/env python3
"""OmniX MT5 screen agent (runs on the MT5 server as a systemd service).

Every few seconds it asks the CRM which live MT5 screens should run
(GET /api/v1/agent/screens), then makes Docker match:
  - starts a container for each screen that is missing,
  - replaces a container whose account changed (new version from the CRM),
  - stops and deletes containers (and their MT5 data) for screens the Founder removed,
and reports each screen's state back (POST /api/v1/agent/screens/<id>/status).

Each screen is container omnix-screen-<slot> on the CRM's private network, so the CRM API can
fetch its picture, with noVNC published on 127.0.0.1:461<slot>0 for the Founder's remote view.
Passwords travel only CRM -> this process -> a 0600 env file read once by `docker run`.
Config: /opt/omnix-mt5/agent.env (CRM_URL, AGENT_TOKEN), mode 0600.
"""
import json
import os
import subprocess
import tempfile
import time
import urllib.request

ENV_FILE = "/opt/omnix-mt5/agent.env"
IMAGE = "omnix-mt5:latest"
NETWORK = "omnix3_edge"
PREFIX = "omnix-screen-"
EVERY = 15


def load_env():
    cfg = {}
    with open(ENV_FILE) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                cfg[k] = v
    return cfg


def api(cfg, method, path, body=None):
    req = urllib.request.Request(
        cfg["CRM_URL"].rstrip("/") + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + cfg["AGENT_TOKEN"], "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        raw = r.read()
        return json.loads(raw) if raw else None


def docker(*args, check=True):
    return subprocess.run(["docker", *args], capture_output=True, text=True, check=check)


def running_screens():
    """name -> labels of every screen container (running or not)."""
    out = docker("ps", "-a", "--filter", "label=omnix.screen=1", "--format", "{{.Names}}").stdout.split()
    result = {}
    for name in out:
        info = json.loads(docker("inspect", name).stdout)[0]
        result[name] = {"labels": info["Config"]["Labels"] or {}, "running": info["State"]["Running"]}
    return result


def volume_for(s):
    return f"omnix-screen-data-{s['id']}-{s['login']}"


def start(s):
    name = f"{PREFIX}{s['slot']}"
    docker("rm", "-f", name, check=False)
    fd, path = tempfile.mkstemp(prefix="screen-", dir="/run")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(f"MT5_LOGIN={s['login']}\nMT5_SERVER={s['server']}\nMT5_PASSWORD={s['password']}\n")
            f.write(f"PASSWORD_KIND={s['passwordKind']}\nSYMBOL={s['symbol']}\n")
        os.chmod(path, 0o600)
        docker(
            "run", "-d", "--name", name, "--hostname", name,
            "--network", NETWORK, "--restart", "unless-stopped",
            "--memory", "1500m", "--cpus", "1.5",
            "--label", "omnix.screen=1", "--label", f"omnix.feed={s['id']}",
            "--label", f"omnix.version={s['version']}", "--label", f"omnix.volume={volume_for(s)}",
            "-v", f"{volume_for(s)}:/data", "-v", "/opt/omnix-mt5/shared:/shared:ro",
            "-p", f"127.0.0.1:461{s['slot']}0:6080",
            "--env-file", path,
            IMAGE,
        )
    finally:
        os.unlink(path)
    print(f"started {name} for feed {s['id']} (v{s['version']})", flush=True)


def stop(name, labels, drop_data):
    # Let MT5 close normally first so it saves its charts (see start.sh).
    docker("stop", "-t", "30", name, check=False)
    docker("rm", "-f", name, check=False)
    if drop_data and labels.get("omnix.volume"):
        docker("volume", "rm", labels["omnix.volume"], check=False)
    print(f"removed {name}", flush=True)


def frame_fresh(name):
    r = docker("exec", name, "sh", "-c", "test $(( $(date +%s) - $(stat -c %Y /streams/frame.jpg) )) -lt 30", check=False)
    return r.returncode == 0


def tick(cfg):
    wanted = {f"{PREFIX}{s['slot']}": s for s in api(cfg, "GET", "/api/v1/agent/screens")}
    have = running_screens()
    for name, info in have.items():
        s = wanted.get(name)
        if not s:
            stop(name, info["labels"], drop_data=True)
        elif info["labels"].get("omnix.feed") != s["id"] or info["labels"].get("omnix.version") != str(s["version"]):
            # Account replaced: drop the old account's MT5 data unless it is the same login.
            stop(name, info["labels"], drop_data=info["labels"].get("omnix.volume") != volume_for(s))
    have = running_screens()
    for name, s in wanted.items():
        if name not in have:
            start(s)
            status = "starting"
        elif not have[name]["running"]:
            status = "error"
        else:
            status = "running" if frame_fresh(name) else "starting"
        try:
            api(cfg, "POST", f"/api/v1/agent/screens/{s['id']}/status", {"status": status})
        except Exception as e:  # the next tick reports again
            print(f"status report failed for {name}: {e}", flush=True)


def main():
    cfg = load_env()
    while True:
        try:
            tick(cfg)
        except Exception as e:
            print(f"tick failed: {e}", flush=True)
        time.sleep(EVERY)


if __name__ == "__main__":
    main()
