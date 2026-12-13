# /sell watchdog on the VPS (SE-60)

`scripts/sell-watchdog.sh` checks https://grayyachts.com/sell (page 200, "Sell Your Yacht" present,
at least 6 vessels, `/api/valuation` answers 400/429 to an empty POST). On failure it rebuilds the
production branch (`restore/prod-plus-leads`) and redeploys, re-checks, and emails either way.
It used to run from a launchd job on Connor's Mac; it now runs from a systemd timer on the VPS so
nothing depends on a laptop being on or awake.

## Layout on the VPS
| Path | What |
| --- | --- |
| `/opt/grayyachts-sell-watchdog/bin/sell-watchdog.sh` | installed copy of `scripts/sell-watchdog.sh` (hash-checked against the repo) |
| `/opt/grayyachts-sell-watchdog/bin/sell-watchdog-vps.sh` | entrypoint: Infisical login, injects `/cloudflare`, runs the watchdog |
| `/opt/grayyachts-sell-watchdog/repo` | throwaway repair checkout (`git reset --hard` happens here) |
| `/var/lib/grayyachts-sell-watchdog` | `down` / `notified` state flags |
| `/etc/systemd/system/grayyachts-sell-watchdog.{service,timer}` | from `ops/systemd/` |
| `/opt/grayyachts-alerts/gmail_alert.py` | installed copy of `scripts/ops/gmail_alert.py`, shared with the other VPS alert senders |

Alerts: logged, not emailed, by default (Connor's rule, 2026-12-12: connor@grayyachts.com gets
exactly one automated email — a separate system's leads handoff alert — and every VPS system
alert must stay visible in a log instead). The watchdog calls the same shared helper as before,
`/opt/grayyachts-alerts/gmail_alert.py` (`scripts/ops/gmail_alert.py` in the repo), but that
helper now appends a JSON line to `/var/log/grayyachts-alerts/alerts.jsonl` on the VPS and
contacts nothing — no Gmail, no OAuth — unless the helper's email switch
(`GMAIL_ALERT_EMAIL_ENABLED=on` or the file `/opt/grayyachts-alerts/EMAIL_ENABLED`) is turned on.
If it ever is turned on, sending is still always to `connor@grayyachts.com` via Gmail (the
connor@grayyachts.com account's own OAuth refresh token); there is no override, and the recipient
cannot be changed by any environment variable or config value.

## Operate
```
systemctl list-timers grayyachts-sell-watchdog.timer
journalctl -u grayyachts-sell-watchdog -n 50 --no-pager
systemctl start grayyachts-sell-watchdog.service        # run a check now
WATCHDOG_MAIL_DRY=1 WATCHDOG_REPO=/opt/grayyachts-sell-watchdog/repo bash scripts/test-sell-watchdog.sh   # no email, no deploy
```
Update the installed script after a PR merges: copy `scripts/sell-watchdog.sh` and
`scripts/ops/sell-watchdog-vps.sh` to `/opt/grayyachts-sell-watchdog/bin/` and compare `sha256sum`.

## Remove the old Mac launchd job (Connor, once)
On the Mac, in Terminal:
```
launchctl bootout gui/$(id -u)/com.grayyachts.sell-watchdog 2>/dev/null
rm -f ~/Library/LaunchAgents/com.grayyachts.sell-watchdog.plist
launchctl list | grep -i grayyachts          # should print nothing
```
Optional tidy-up: `rm -rf ~/.local/state/grayyachts-sell-watchdog ~/Library/Logs/grayyachts-sell-watchdog.log`,
delete the keychain item (Keychain Access, search `resend-api-key`, account `grayyachts-watchdog`), and
remove the `.claude/worktrees/sell-watchdog` checkout (`git worktree remove` from the grayyachts.com repo).
Do not run both: two watchdogs would both try to redeploy.
