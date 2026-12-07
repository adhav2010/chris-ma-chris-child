#!/usr/bin/env python3
"""
Batch instagrapi DM reminder sender for ChrisMaVerse.
Logs in once and sends personalized dare reminder DMs to Chris Mas
and Chris Children with polite rate-limit delays.
"""
import argparse
import json
import os
import random
import sys
import time

from ig_client import get_logged_in_client


def normalize_tasks(raw_tasks, self_username=""):
    """Deduplicate by (lowercase handle, kind) while preserving order and skipping bot's own account."""
    seen = set()
    tasks = []
    for item in raw_tasks:
        username = str(item.get("username") or "").lstrip("@").strip().lower()
        kind = str(item.get("kind") or "reminder").strip().lower()
        message = str(item.get("message") or "").strip()
        if not username or username == self_username or not message:
            continue
        dedupe_key = (username, kind)
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        tasks.append(
            {
                "username": username,
                "kind": kind,
                "message": message,
            }
        )
    return tasks


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Send batch ChrisMaVerse dare reminder DMs via Instagram."
    )
    parser.add_argument(
        "--tasks-stdin",
        action="store_true",
        help="Read JSON array of {username, kind, message} objects from stdin",
    )
    args = parser.parse_args()

    if not args.tasks_stdin:
        print("--tasks-stdin must be provided.", file=sys.stderr)
        return 6

    try:
        payload = json.load(sys.stdin)
        raw_tasks = [t for t in payload if isinstance(t, dict)] if isinstance(payload, list) else []
    except Exception as exc:
        print(f"Invalid JSON on stdin: {exc}", file=sys.stderr)
        return 6

    self_username = (os.getenv("IG_USERNAME") or "").lstrip("@").strip().lower()
    tasks = normalize_tasks(raw_tasks, self_username=self_username)
    if not tasks:
        print(
            json.dumps(
                {
                    "results": [],
                    "summary": {
                        "total": 0,
                        "dmsSent": 0,
                        "dmsFailed": 0,
                    },
                }
            )
        )
        return 0

    client = get_logged_in_client()

    results = []
    resolved_user_ids = {}
    dms_sent = 0
    dms_failed = 0

    for idx, task in enumerate(tasks):
        if idx > 0:
            time.sleep(random.uniform(1.5, 3.0))

        username = task["username"]
        kind = task["kind"]
        message = task["message"]
        entry = {"username": username, "kind": kind, "dmStatus": "unknown"}

        user_id = resolved_user_ids.get(username)
        if user_id is None:
            try:
                user_id = int(client.user_id_from_username(username))
                resolved_user_ids[username] = user_id
            except Exception as exc:
                dms_failed += 1
                entry["dmStatus"] = "failed"
                entry["dmError"] = str(exc)
                results.append(entry)
                print(f"Failed to resolve @{username}: {exc}", file=sys.stderr)
                continue

        try:
            client.direct_send(message, [user_id])
            dms_sent += 1
            entry["dmStatus"] = "sent"
        except Exception as exc:
            dms_failed += 1
            entry["dmStatus"] = "failed"
            entry["dmError"] = str(exc)
            print(f"Failed to send {kind} DM to @{username}: {exc}", file=sys.stderr)

        results.append(entry)

    print(
        json.dumps(
            {
                "results": results,
                "summary": {
                    "total": len(tasks),
                    "dmsSent": dms_sent,
                    "dmsFailed": dms_failed,
                },
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
