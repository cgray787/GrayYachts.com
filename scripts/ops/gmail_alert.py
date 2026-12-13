#!/usr/bin/env python3
"""Shared VPS alert sender for ops scripts.

Connor's rule (2026-12-12): connor@grayyachts.com gets exactly ONE automated
email -- the leads handoff alert from a different system. Every VPS system
alert that used to go through this module (health, watchdog, newsletter
failure/preflight, SEO editorial loop) must stop emailing by default and
stay visible in a log on the VPS instead.

DEFAULT BEHAVIOUR (no network, no OAuth): send_alert()/the CLI append one
JSON line -- {"at": <ISO-8601 UTC>, "from_name":..., "subject":...,
"body":...} -- to a log file (default /var/log/grayyachts-alerts/alerts.jsonl,
overridable with GMAIL_ALERT_LOG) and return/print a synthetic id
"logged-<epoch-millis>". Nothing is sent anywhere; Gmail/OAuth is never
contacted. The log directory is created with mode 0o755 and the file with
mode 0o640 if missing. If the log path cannot be written (permissions,
read-only /var, etc.) a fallback path next to this script is tried, and
failing that the line goes to stderr -- this module never raises for a
logging failure.

REVERSIBLE SWITCH -- the real send path (unchanged below) only runs when
EITHER:
  - env var GMAIL_ALERT_EMAIL_ENABLED=on, OR
  - the file /opt/grayyachts-alerts/EMAIL_ENABLED exists
    (path overridable with GMAIL_ALERT_ENABLE_FILE, mainly for tests).
Default is OFF, per Connor's one-email rule above. Flipping either switch
restores the original Gmail-send behaviour verbatim, including every safety
check below.

When enabled, sends a plain-text email from the connor@grayyachts.com Gmail
account (OAuth refresh token) to connor@grayyachts.com ONLY -- there is no
parameter, env var, or config field anywhere in this module that can change
the recipient. Internal alerts only; never used to email a lead or any
other address.

Reads the same Gmail OAuth connection file the server email poller and CRM
reminder worker already use: {client_id, client_secret, refresh_token,
sender, enabled} at GMAIL_ALERT_CONFIG (default
/root/.config/graycapital/n8n/gmail-connor-grayyachts.json). Its contents are
never copied, printed, or logged. Checks mirror
/opt/grayyachts-automation/marketplace/reminder-worker.mjs: the connection
must be enabled, its stored sender must be connor@grayyachts.com, and the
token's own Gmail profile must report that same address before anything is
sent.

CLI:
    echo "body text" | python3 gmail_alert.py --from-name "Gray Yachts Health" --subject "..."
    python3 gmail_alert.py --from-name "..." --subject "..." --dry-run < body.txt

Prints {"id": "<id>"} on success (a Gmail message id when the email switch is
on, otherwise "logged-<epoch-millis>"). On failure, exits 1 with a short,
non-secret reason on stderr (HTTP status codes only -- never config
contents, never log contents). --dry-run validates/describes what would
happen and sends/logs nothing.

Library:
    from gmail_alert import send_alert, AlertError
    message_id = send_alert(subject, body, from_name)
"""
import argparse
import base64
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from email.header import Header
from pathlib import Path

RECIPIENT = 'connor@grayyachts.com'  # hard-coded; no override exists anywhere in this module
DEFAULT_CONFIG = Path('/root/.config/graycapital/n8n/gmail-connor-grayyachts.json')
TOKEN_URL = 'https://oauth2.googleapis.com/token'
PROFILE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/profile'
SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
TIMEOUT = 25

# -- log-only default (Connor's one-email rule, 2026-12-12) -----------------
DEFAULT_LOG = Path('/var/log/grayyachts-alerts/alerts.jsonl')
# Tried if the real log path can't be written (permissions, read-only /var, ...).
FALLBACK_LOG = Path(__file__).resolve().with_name('.grayyachts-alerts.jsonl')
LOG_DIR_MODE = 0o755
LOG_FILE_MODE = 0o640
BODY_CAP = 20000

ENABLE_ENV = 'GMAIL_ALERT_EMAIL_ENABLED'
DEFAULT_ENABLE_FILE = Path('/opt/grayyachts-alerts/EMAIL_ENABLED')


class AlertError(RuntimeError):
    """Raised with a short, non-secret message only (never config contents)."""


def _log_path():
    return Path(os.environ.get('GMAIL_ALERT_LOG', str(DEFAULT_LOG)))


def _enable_file_path():
    return Path(os.environ.get('GMAIL_ALERT_ENABLE_FILE', str(DEFAULT_ENABLE_FILE)))


def _email_enabled():
    """True only if the reversible switch is explicitly on. Default: off."""
    if os.environ.get(ENABLE_ENV, '').strip().lower() == 'on':
        return True
    try:
        return _enable_file_path().exists()
    except OSError:
        return False


def _utc_now_iso():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _write_log_line(path, line):
    """Create the dir/file with the required modes if missing, then append one line.
    Raises OSError on any failure so the caller can fall back; never called directly
    from outside this module."""
    dir_existed = path.parent.exists()
    path.parent.mkdir(parents=True, exist_ok=True)
    if not dir_existed:
        # Only set the mode on a directory we just created -- chmod'ing a pre-existing
        # one could both mask a deliberately locked-down path and (since mkdir with
        # exist_ok never fails on it) silently "fix" the exact unwritable-path case
        # this function is supposed to let the caller fall back from.
        try:
            os.chmod(path.parent, LOG_DIR_MODE)
        except OSError:
            pass  # best-effort; a dir we don't own may refuse chmod
    is_new = not path.exists()
    with open(path, 'a', encoding='utf-8') as handle:
        handle.write(line + '\n')
    if is_new:
        try:
            os.chmod(path, LOG_FILE_MODE)
        except OSError:
            pass


def _append_alert_log(subject, body, from_name):
    """Append one JSON line describing the alert. Never raises -- falls back to a
    path next to this script, then to stderr, if the primary path can't be used."""
    record = {
        'at': _utc_now_iso(),
        'from_name': from_name,
        'subject': subject,
        'body': body[:BODY_CAP],
    }
    line = json.dumps(record)
    for path in (_log_path(), FALLBACK_LOG):
        try:
            _write_log_line(path, line)
            return
        except OSError:
            continue
    print(line, file=sys.stderr)


def _log_only_send(subject, body, from_name):
    """The default alert path: log locally, contact nothing, return a synthetic id."""
    _append_alert_log(subject, body, from_name)
    return f'logged-{int(time.time() * 1000)}'


def _config_path():
    return Path(os.environ.get('GMAIL_ALERT_CONFIG', str(DEFAULT_CONFIG)))


def _load_config():
    path = _config_path()
    try:
        config = json.loads(path.read_text())
    except OSError as error:
        raise AlertError(f'cannot read Gmail alert config ({type(error).__name__})') from None
    except json.JSONDecodeError:
        raise AlertError('Gmail alert config is not valid JSON') from None
    # Same checks as reminder-worker.mjs's connectGmail: enabled, and the stored
    # sender must be exactly the one recipient this module will ever send to.
    sender = str(config.get('sender', '')).strip().lower()
    if not config.get('enabled'):
        raise AlertError('Gmail alert connection is not enabled')
    if sender != RECIPIENT:
        raise AlertError('Gmail alert connection sender does not match ' + RECIPIENT)
    for key in ('client_id', 'client_secret', 'refresh_token'):
        if not str(config.get(key, '')).strip():
            raise AlertError(f'Gmail alert config is missing {key}')
    return config


def _post_json(url, data, headers=None):
    request = urllib.request.Request(url, data=json.dumps(data).encode(),
                                      headers={'Content-Type': 'application/json', **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            return json.loads(response.read().decode())
    except urllib.error.HTTPError as error:
        raise AlertError(f'Gmail API HTTP {error.code}') from None
    except urllib.error.URLError:
        raise AlertError('Gmail API unreachable') from None


def _refresh_token(config):
    request = urllib.request.Request(TOKEN_URL, data=urllib.parse.urlencode({
        'client_id': config['client_id'], 'client_secret': config['client_secret'],
        'refresh_token': config['refresh_token'], 'grant_type': 'refresh_token',
    }).encode(), headers={'Content-Type': 'application/x-www-form-urlencoded'})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            token = json.loads(response.read().decode()).get('access_token')
    except urllib.error.HTTPError as error:
        raise AlertError(f'Gmail token refresh HTTP {error.code}') from None
    except urllib.error.URLError:
        raise AlertError('Gmail token refresh unreachable') from None
    if not token:
        raise AlertError('Gmail token refresh returned no access token')
    return token


def _verify_profile(access_token, sender):
    request = urllib.request.Request(PROFILE_URL, headers={'Authorization': 'Bearer ' + access_token})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            profile = json.loads(response.read().decode())
    except urllib.error.HTTPError as error:
        raise AlertError(f'Gmail profile check HTTP {error.code}') from None
    except urllib.error.URLError:
        raise AlertError('Gmail profile check unreachable') from None
    if str(profile.get('emailAddress', '')).strip().lower() != sender:
        raise AlertError('Gmail profile does not match the configured sender')


_HEADER_UNSAFE = re.compile(r'[\r\n]')


def _header_safe(value):
    # Strip CR/LF so a subject/from-name can never inject extra headers or recipients.
    return _HEADER_UNSAFE.sub(' ', str(value))


def _encode_header(value):
    value = _header_safe(value)
    try:
        value.encode('ascii')
        return value
    except UnicodeEncodeError:
        return Header(value, 'utf-8').encode()  # RFC 2047 encoded-word


def _format_from(sender, from_name):
    # The display name is RFC 2047-encoded if needed; the address itself stays
    # plain ASCII outside the encoded word, as RFC 2047 requires.
    name = _encode_header(from_name) if from_name else None
    return f'{name} <{sender}>' if name else sender


def _build_raw_message(sender, subject, body, from_name):
    headers = (
        f'From: {_format_from(sender, from_name)}\r\n'
        f'To: {RECIPIENT}\r\n'
        f'Subject: {_encode_header(subject)}\r\n'
        'MIME-Version: 1.0\r\n'
        'Content-Type: text/plain; charset="utf-8"\r\n'
        'Content-Transfer-Encoding: base64\r\n'
    )
    encoded_body = base64.b64encode(body.encode('utf-8')).decode('ascii')
    message = (headers + '\r\n' + encoded_body).encode('utf-8')
    return base64.urlsafe_b64encode(message).decode('ascii').rstrip('=')


def _send_via_gmail(subject, body, from_name):
    """The original Gmail send path, unchanged. Only reached when the reversible
    switch (GMAIL_ALERT_EMAIL_ENABLED=on or the EMAIL_ENABLED file) is on."""
    config = _load_config()
    sender = str(config['sender']).strip().lower()
    access_token = _refresh_token(config)
    _verify_profile(access_token, sender)
    raw = _build_raw_message(sender, subject, body, from_name)
    result = _post_json(SEND_URL, {'raw': raw}, headers={'Authorization': 'Bearer ' + access_token})
    message_id = result.get('id')
    if not message_id:
        raise AlertError('Gmail send did not return a message id')
    return message_id


def send_alert(subject, body, from_name):
    """Log the alert locally and return a "logged-<epoch-millis>" id (default), or
    -- only when the reversible email switch is on -- send it to
    connor@grayyachts.com via Gmail and return the Gmail message id.
    Raises AlertError (short, non-secret message) only on a real-send failure;
    the log-only default path never raises."""
    if not _email_enabled():
        return _log_only_send(subject, body, from_name)
    return _send_via_gmail(subject, body, from_name)


def main():
    parser = argparse.ArgumentParser(
        description='Record a VPS alert (logged by default; emailed via Gmail to '
                    'connor@grayyachts.com only when explicitly enabled).')
    parser.add_argument('--from-name', required=True)
    parser.add_argument('--subject', required=True)
    parser.add_argument('--dry-run', action='store_true',
                         help='Describe what would happen and do it to nothing: '
                              'no log line written, no email sent.')
    args = parser.parse_args()
    body = sys.stdin.read()
    if args.dry_run:
        if _email_enabled():
            try:
                _load_config()  # validates presence/shape without printing it
            except AlertError as error:
                print(str(error), file=sys.stderr)
                sys.exit(1)
            print(json.dumps({'dry_run': True, 'mode': 'email', 'to': RECIPIENT,
                               'subject': args.subject, 'from_name': args.from_name}))
        else:
            print(json.dumps({'dry_run': True, 'mode': 'log', 'log_path': str(_log_path()),
                               'subject': args.subject, 'from_name': args.from_name}))
        return
    try:
        message_id = send_alert(args.subject, body, args.from_name)
    except AlertError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    print(json.dumps({'id': message_id}))


if __name__ == '__main__':
    main()
