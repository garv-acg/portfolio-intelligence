from __future__ import annotations

import argparse
import json
import os
import smtplib
import socket
import subprocess
import sys
import time
from datetime import date, datetime, timezone
from email.mime.text import MIMEText
from pathlib import Path
from zoneinfo import ZoneInfo

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent
load_dotenv(PROJECT_ROOT / ".env")
sys.path.insert(0, str(PROJECT_ROOT))

from app.email.send_email import send_with_resend  # noqa: E402

LOG_DIR      = PROJECT_ROOT / "logs"
LOG_FILE     = LOG_DIR / "overnight_runs.log"
STATUS_FILE  = LOG_DIR / "send_status.jsonl"
HTML_OUT     = PROJECT_ROOT / "output" / "latest_newsletter.html"
DASHBOARD_DATA = PROJECT_ROOT / "site" / "data" / "latest.json"

# Check every few seconds at first, then every few minutes until midnight (local).
# One process does all the waiting, so the brief is still sent at most once.
NETWORK_QUICK_WAIT_SECS = 120
NETWORK_QUICK_INTERVAL = 5
NETWORK_SLOW_INTERVAL = 300


def market_has_closed(now: datetime | None = None) -> bool:
    """True from 4 PM New York time, so a catch-up run after sleep can't send a morning brief."""
    ny = ZoneInfo("America/New_York")
    return (now.astimezone(ny) if now else datetime.now(ny)).hour >= 16


def write_log(message: str) -> None:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).isoformat()
    line = f"[{timestamp}] {message}"
    print(line)
    with LOG_FILE.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def wait_for_network() -> bool:
    """Block until DNS resolves or the local day ends. Returns True if network is up."""
    start_day = date.today()
    # Wall clock, not monotonic: time the Mac spends asleep has to count.
    started = time.time()
    waiting = False
    slow = False
    while date.today() == start_day:
        try:
            socket.getaddrinfo("smtp.gmail.com", 465, proto=socket.IPPROTO_TCP)
            if waiting:
                write_log(f"NETWORK | Ready after {int(time.time() - started)}s wait")
            return True
        except OSError:
            if not waiting:
                write_log(f"NETWORK | Not ready yet — will retry every {NETWORK_QUICK_INTERVAL}s")
                waiting = True
            if not slow and time.time() - started >= NETWORK_QUICK_WAIT_SECS:
                write_log(f"NETWORK | Still down — retrying every {NETWORK_SLOW_INTERVAL}s until midnight")
                slow = True
            time.sleep(NETWORK_SLOW_INTERVAL if slow else NETWORK_QUICK_INTERVAL)
    write_log("NETWORK | Day ended with no network connectivity")
    return False


def run_step(name: str, command: list[str], timeout_secs: int = 600) -> tuple[bool, str]:
    write_log(f"START | {name}")
    result = subprocess.run(
        command,
        cwd=str(PROJECT_ROOT),
        capture_output=True,
        text=True,
        check=False,
        timeout=timeout_secs,
    )
    output = (result.stdout or "") + ("\n" + result.stderr if result.stderr else "")
    if result.returncode == 0:
        write_log(f"SUCCESS | {name}")
    else:
        write_log(f"FAIL | {name} | exit={result.returncode}")
    if output.strip():
        write_log(f"OUTPUT | {name}\n{output.strip()}")
    return result.returncode == 0, output.strip()


def newsletter_was_generated_since(started: float) -> bool:
    """Return True if output/latest_newsletter.html was written after `started`."""
    return HTML_OUT.exists() and HTML_OUT.stat().st_mtime >= started


def write_status(
    generate_ok: bool,
    send_ok: bool | None,
    alert_ok: bool | None,
    error: str | None,
    deploy_ok: bool | None = None,
) -> None:
    """Append one line to logs/send_status.jsonl summarizing today's run."""
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    record = {
        "date": date.today().isoformat(),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "generate_ok": generate_ok,
        "send_ok": send_ok,
        "deploy_ok": deploy_ok,
        "alert_ok": alert_ok,
        "error": error,
    }
    with STATUS_FILE.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record) + "\n")

    # Best-effort mirror to Postgres so the remote Control Center (which can't
    # see this machine's local files) can show "last run" status. Never lets
    # a Postgres hiccup affect the local run — this is purely additive.
    if os.environ.get("DATABASE_URL", "").strip():
        try:
            from server.db import init_db, record_pipeline_status
            init_db()
            record_pipeline_status(record["date"], generate_ok, send_ok, deploy_ok, error)
        except Exception as exc:
            write_log(f"WARN | Could not mirror run status to Postgres: {exc}")


def deploy_dashboard() -> tuple[bool, str]:
    """Publish site/ (including today's freshly generated site/data/*.json) to
    Netlify via `netlify deploy --prod`. Independent of the email send — a
    deploy failure is logged and alerted on but never blocks the newsletter
    email, and a dashboard-generation failure never blocks this deploy from
    at least trying with whatever data/HTML already exist on disk."""
    if not DASHBOARD_DATA.exists():
        return False, "site/data/latest.json missing — dashboard export did not run"

    write_log("START | Deploy dashboard to Netlify")
    try:
        result = subprocess.run(
            ["netlify", "deploy", "--prod", "--dir=site", "--json"],
            cwd=str(PROJECT_ROOT),
            capture_output=True,
            text=True,
            check=False,
            timeout=180,
        )
    except (subprocess.TimeoutExpired, FileNotFoundError) as exc:
        write_log(f"FAIL | Deploy dashboard to Netlify | {exc}")
        return False, str(exc)

    if result.returncode != 0:
        output = (result.stdout or "") + ("\n" + result.stderr if result.stderr else "")
        write_log(f"FAIL | Deploy dashboard to Netlify | exit={result.returncode}\n{output.strip()}")
        return False, output.strip()

    try:
        payload = json.loads(result.stdout)
        url = payload.get("deploy_url") or payload.get("url", "")
    except (json.JSONDecodeError, AttributeError):
        url = ""
    write_log(f"SUCCESS | Deploy dashboard to Netlify | {url}")
    return True, url


def send_failure_alert(failed_step: str, output: str) -> bool:
    """Alert on a different transport than Gmail, so a Gmail-side problem
    (the thing most likely to be failing) can't also take out the alert."""
    today = date.today().strftime("%B %d, %Y")
    subject = f"Newsletter Failed — {today}"
    body_text = (
        f"Newsletter automation failed on {today}.\n\n"
        f"Failed step: {failed_step}\n\n"
        f"Output:\n{output[:2000] if output else '(no output)'}\n\n"
        f"Check logs at: {LOG_FILE}\n"
    )

    resend_key = os.getenv("RESEND_API_KEY", "").strip()
    email_from = os.getenv("EMAIL_FROM", "").strip()
    email_to   = os.getenv("EMAIL_TO", "").strip()
    try:
        if send_with_resend(resend_key, email_from, email_to, subject, f"<pre>{body_text}</pre>"):
            write_log(f"ALERT | Failure notification sent via Resend to {email_to}")
            return True
    except Exception as exc:
        write_log(f"ALERT | Resend failure notification failed: {exc}")

    # Last resort: a local macOS notification needs no network at all.
    try:
        safe_body = body_text.replace('"', "'").splitlines()[0][:200]
        subprocess.run(
            ["osascript", "-e", f'display notification "{safe_body}" with title "{subject}"'],
            check=False,
            timeout=10,
        )
        write_log("ALERT | Sent local macOS notification (Resend unavailable)")
        return True
    except Exception as exc:
        write_log(f"ALERT | Could not show local notification either: {exc}")
        return False


def main() -> None:
    parser = argparse.ArgumentParser(description="Overnight newsletter runner.")
    parser.add_argument("--skip-email",  action="store_true", help="Generate but do not send.")
    parser.add_argument("--skip-deploy", action="store_true", help="Generate but do not deploy the dashboard to Netlify.")
    parser.add_argument("--dry-run",     action="store_true", help="Show steps without running.")
    parser.add_argument("--force",       action="store_true", help="Send even before the market close.")
    args = parser.parse_args()

    python = sys.executable

    # main.py is the single entry point — generate_hybrid_newsletter.py has no __main__
    # and does nothing when called directly.
    steps = [
        ("Generate newsletter", [python, str(PROJECT_ROOT / "main.py")]),
    ]
    if not args.skip_email:
        steps.append(("Send newsletter email", [python, str(PROJECT_ROOT / "send_newsletter.py")]))

    write_log("OVERNIGHT WORKFLOW STARTED")

    if args.dry_run:
        for name, command in steps:
            write_log(f"DRY RUN | {name} | {' '.join(command)}")
        if not args.skip_deploy:
            write_log("DRY RUN | Deploy dashboard to Netlify | netlify deploy --prod --dir=site --json")
        write_log("OVERNIGHT WORKFLOW DRY RUN COMPLETE")
        return

    if not (args.skip_email or args.force or market_has_closed()):
        write_log("OVERNIGHT WORKFLOW SKIPPED — before the 4 PM ET market close")
        return

    # Wait for network before doing anything that touches the internet
    if not wait_for_network():
        write_log("OVERNIGHT WORKFLOW ABORTED — no network")
        write_status(generate_ok=False, send_ok=None, alert_ok=None, error="no network")
        raise SystemExit(1)

    generate_ok = False
    send_ok: bool | None = None
    deploy_ok: bool | None = None

    for name, command in steps:
        step_started = time.time()
        ok, output = run_step(name, command)

        # After generation, verify this run actually wrote the output file.
        # If main.py exited 0 but didn't write a fresh file, treat it as failure.
        if ok and name == "Generate newsletter":
            if not newsletter_was_generated_since(step_started - 1):
                write_log(
                    "FAIL | Generate newsletter | exit=0 but latest_newsletter.html "
                    "was NOT updated by this run — pipeline may have silently failed"
                )
                ok = False
                output += "\n[overnight_runner] File freshness check failed."

        if name == "Generate newsletter":
            generate_ok = ok
        elif name == "Send newsletter email":
            send_ok = ok

        if not ok:
            write_log("OVERNIGHT WORKFLOW FAILED")
            alert_ok = send_failure_alert(name, output) if not args.skip_email else None
            write_status(generate_ok=generate_ok, send_ok=send_ok, deploy_ok=deploy_ok, alert_ok=alert_ok, error=f"{name}: {output[:500]}")
            raise SystemExit(1)

        # Deploying the dashboard is independent of the email send — a bad
        # deploy should never stop the newsletter email, and vice versa. It
        # runs right after a successful generation, outside the abort-on-fail
        # loop above, so it never takes down the rest of the run.
        if name == "Generate newsletter" and not args.skip_deploy:
            deploy_ok, deploy_output = deploy_dashboard()
            if not deploy_ok:
                send_failure_alert("Deploy dashboard", deploy_output) if not args.skip_email else None

    write_log("OVERNIGHT WORKFLOW COMPLETE")
    write_status(generate_ok=generate_ok, send_ok=send_ok, deploy_ok=deploy_ok, alert_ok=None, error=None)


if __name__ == "__main__":
    main()
