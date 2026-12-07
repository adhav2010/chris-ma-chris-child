#!/usr/bin/env python3
"""
Batch instagrapi onboarding helper for ChrisMaVerse.
Logs in once, ensures each participant is followed (leaving already-followed/
requested accounts untouched), and optionally sends a personalized welcome DM
with their assigned Chris Child and rules.
"""
import argparse
import json
import os
import random
import sys
import time

from ig_client import get_logged_in_client


def normalize_tasks(raw_tasks, self_username=""):
    """Deduplicate by lowercase handle while preserving order and skipping bot's own account."""
    seen = set()
    tasks = []
    for item in raw_tasks:
        username = str(item.get("username") or "").lstrip("@").strip().lower()
        if not username or username == self_username or username in seen:
            continue
        seen.add(username)
        message = item.get("message")
        tasks.append(
            {
                "username": username,
                "message": str(message) if message else "",
            }
        )
    return tasks


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Auto-follow ChrisMaVerse participants and optionally send welcome DMs via Instagram."
    )
    parser.add_argument(
        "--handles",
        nargs="+",
        help="Target Instagram usernames (without @) for follow-only mode",
    )
    parser.add_argument(
        "--tasks-stdin",
        action="store_true",
        help="Read JSON array of {username, message} objects from stdin",
    )
    args = parser.parse_args()

    raw_tasks = []
    if args.tasks_stdin:
        try:
            payload = json.load(sys.stdin)
            if isinstance(payload, list):
                raw_tasks = [t for t in payload if isinstance(t, dict)]
        except Exception as exc:
            print(f"Invalid JSON on stdin: {exc}", file=sys.stderr)
            return 6
    elif args.handles:
        raw_tasks = [{"username": h, "message": ""} for h in args.handles]
    else:
        print("Either --handles or --tasks-stdin must be provided.", file=sys.stderr)
        return 6

    self_username = (os.getenv("IG_USERNAME") or "").lstrip("@").strip().lower()
    tasks = normalize_tasks(raw_tasks, self_username=self_username)
    if not tasks:
        print(
            json.dumps(
                {
                    "results": [],
                    "summary": {
                        "followedOrRequested": 0,
                        "alreadyConnected": 0,
                        "followFailed": 0,
                        "failed": 0,
                        "dmsSent": 0,
                        "dmsFailed": 0,
                    },
                }
            )
        )
        return 0

    client = get_logged_in_client()

    results = []
    followed_or_requested = 0
    already_connected = 0
    follow_failed = 0
    dms_sent = 0
    dms_failed = 0

    for idx, task in enumerate(tasks):
        if idx > 0:
            time.sleep(random.uniform(1.5, 3.0))

        username = task["username"]
        message = task["message"]
        entry = {"username": username, "status": "unknown"}

        try:
            user_id = client.user_id_from_username(username)
        except Exception as exc:
            follow_failed += 1
            entry["status"] = "failed"
            entry["error"] = str(exc)
            if message:
                dms_failed += 1
                entry["dmStatus"] = "failed"
                entry["dmError"] = str(exc)
            results.append(entry)
            print(f"Failed to resolve @{username}: {exc}", file=sys.stderr)
            continue

        try:
            changed = client.user_follow(str(user_id))
            if changed:
                followed_or_requested += 1
                entry["status"] = "followed_or_requested"
            else:
                already_connected += 1
                entry["status"] = "already_following_or_requested"
        except Exception as exc:
            follow_failed += 1
            entry["status"] = "failed"
            entry["error"] = str(exc)
            print(f"Failed to follow @{username}: {exc}", file=sys.stderr)

        if message:
            time.sleep(random.uniform(1.0, 2.0))
            try:
                client.direct_send(message, [int(user_id)])
                dms_sent += 1
                entry["dmStatus"] = "sent"
            except Exception as exc:
                dms_failed += 1
                entry["dmStatus"] = "failed"
                entry["dmError"] = str(exc)
                print(f"Failed to send welcome DM to @{username}: {exc}", file=sys.stderr)

        results.append(entry)

    print(
        json.dumps(
            {
                "results": results,
                "summary": {
                    "followedOrRequested": followed_or_requested,
                    "alreadyConnected": already_connected,
                    "followFailed": follow_failed,
                    "failed": follow_failed,
                    "dmsSent": dms_sent,
                    "dmsFailed": dms_failed,
                },
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
