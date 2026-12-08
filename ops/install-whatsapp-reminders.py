#!/usr/bin/env python3
"""Install the central reminders integration without changing any WPPConnect session."""
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

OPS = Path(__file__).resolve().parent
ROOT = Path("/opt/torneios-supabase")
RUNTIME = Path("/opt/torneios-whatsapp")
NGINX = Path("/etc/nginx/sites-enabled/torneios").resolve(strict=True)
SNIPPET = Path("/etc/nginx/snippets/torneios-whatsapp-admin.conf")
ADMIN_ENV = Path("/etc/torneios-whatsapp-admin.env")
REMINDERS_ENV = Path("/etc/torneios-whatsapp-reminders.env")
EMAIL_ENV = Path("/etc/torneios-reschedule-email.env")
SESSION = "torneios-central"


def env_file(path):
    return {key: value.strip().strip('"') for key, value in (line.split("=", 1) for line in path.read_text().splitlines() if "=" in line and not line.startswith("#"))}


def write(path, data, mode=0o644):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        os.fchmod(handle.fileno(), mode)
        handle.write(data)
    os.replace(temporary, path)


def generate_session_token():
    # Retrieve the master secret as process data only. It never goes to the frontend, config files or stdout.
    raw_env = subprocess.check_output([
        "docker", "inspect", "silencioalecrim-agent-wppconnect-1", "--format", "{{json .Config.Env}}",
    ], text=True, stderr=subprocess.PIPE)
    environment = dict(entry.split("=", 1) for entry in json.loads(raw_env))
    route = f"http://127.0.0.1:21465/api/{SESSION}/{quote(environment['SECRET_KEY'], safe='')}/generate-token"
    with urlopen(Request(route, data=b"{}", headers={"Content-Type": "application/json"}), timeout=10) as response:
        token = json.load(response)["token"]
    if not re.fullmatch(r"[A-Za-z0-9._$-]{20,300}", token):
        raise ValueError("Invalid session token response")
    return token


def install():
    secrets = env_file(ROOT / ".env")
    token = next((env_file(path)["WPP_SESSION_TOKEN"] for path in (ADMIN_ENV, REMINDERS_ENV) if path.exists()), None)
    token = token or generate_session_token()
    for path, key, value in (
        (ADMIN_ENV, "SUPABASE_ANON_KEY", secrets["ANON_KEY"]),
        (REMINDERS_ENV, "SUPABASE_SERVICE_KEY", secrets["SERVICE_ROLE_KEY"]),
    ):
        write(path, f"WPP_SESSION_TOKEN={token}\n{key}={value}\n".encode(), 0o600)

    resend_names = subprocess.check_output([
        "docker", "exec", "supabase-db", "psql", "-XqAt", "-U", "postgres", "-d", "postgres", "-c",
        "SELECT DISTINCT resend_secret_name FROM public.organizations WHERE resend_secret_name IS NOT NULL",
    ], text=True).splitlines()
    resend = {name: secrets[name] for name in ["RESEND_API_KEY", *resend_names]
              if re.fullmatch(r"RESEND_[A-Z0-9_]+", name) and secrets.get(name)}
    email_env = {"SUPABASE_SERVICE_KEY": secrets["SERVICE_ROLE_KEY"], **resend}
    write(EMAIL_ENV, "".join(f"{key}={value}\n" for key, value in email_env.items()).encode(), 0o600)

    RUNTIME.mkdir(mode=0o755, exist_ok=True)
    for file in ("whatsapp_match_reminders.py", "match_reschedule_email.py", "communication_mail.py", "email_languages.json"):
        write(RUNTIME / file, (OPS / file).read_bytes())
    for unit in ("torneios-whatsapp-admin.service", "torneios-whatsapp-reminders.service", "torneios-whatsapp-reminders.timer",
                 "torneios-reschedule-email.service", "torneios-reschedule-email.timer"):
        write(Path("/etc/systemd/system") / unit, (OPS / unit).read_bytes())
    write(SNIPPET, (OPS / "whatsapp-reminders.nginx.conf").read_bytes())
    original = NGINX.read_bytes()
    include = b"    include /etc/nginx/snippets/torneios-whatsapp-admin.conf;\n\n"
    anchor = b"    location /api/ {"
    if include not in original:
        if original.count(anchor) != 1:
            raise ValueError("Missing Nginx API location")
        write(NGINX, original.replace(anchor, include + anchor, 1))
    if subprocess.run(["nginx", "-t"]).returncode != 0:
        write(NGINX, original)
        raise RuntimeError("Invalid Nginx configuration")
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "reset-failed", "torneios-whatsapp-admin.service", "torneios-whatsapp-reminders.service"], check=False)
    subprocess.run(["systemctl", "enable", "--now", "torneios-whatsapp-admin.service", "torneios-whatsapp-reminders.timer", "torneios-reschedule-email.timer"], check=True)
    subprocess.run(["systemctl", "restart", "torneios-whatsapp-admin.service"], check=True)
    subprocess.run(["systemctl", "reload", "nginx"], check=True)
    print("Central WhatsApp pairing and reminder timer installed.")


if __name__ == "__main__":
    try:
        install()
    except Exception as error:
        # Errors involving URLs or remote responses can contain keys.
        print(f"WhatsApp installation failed: {type(error).__name__}", file=sys.stderr)
        sys.exit(1)
