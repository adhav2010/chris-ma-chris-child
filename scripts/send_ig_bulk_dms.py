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


def normalize_group_announcements(raw_announcements):
    """Normalize group announcement tasks while preserving order."""
    seen = set()
    items = []
    for item in raw_announcements or []:
        if not isinstance(item, dict):
            continue
        group_title = str(item.get("groupTitle") or "").strip()
        thread_id = str(item.get("threadId") or "").strip()
        message = str(item.get("message") or "").strip()
        if (not group_title and not thread_id) or not message:
            continue
        dedupe_key = (thread_id or group_title.lower(), message)
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        items.append(
            {
                "groupTitle": group_title,
                "threadId": thread_id,
                "message": message,
            }
        )
    return items


def _match_group_thread(threads, target_lower):
    matches = []
    seen_group_titles = []
    for t in threads or []:
        title = str(getattr(t, "thread_title", None) or "").strip()
        is_group = bool(getattr(t, "is_group", False)) or len(getattr(t, "users", None) or []) > 1
        if is_group and title:
            seen_group_titles.append(title)
        if is_group and title.lower() == target_lower:
            matches.append(t)
    if matches:
        matches.sort(
            key=lambda t: str(getattr(t, "last_activity_at", "") or ""),
            reverse=True,
        )
        return matches[0], seen_group_titles
    return None, seen_group_titles


def resolve_group_thread_id(client, group_title, explicit_thread_id=""):
    if explicit_thread_id:
        return str(explicit_thread_id).strip()

    target_lower = str(group_title or "").strip().lower()
    if not target_lower:
        raise ValueError("Group title is required when threadId is not provided.")

    seen_titles = []

    primary_threads = client.direct_threads(amount=50, thread_message_limit=1)
    match, titles = _match_group_thread(primary_threads, target_lower)
    seen_titles.extend(titles)
    if match:
        return str(match.id)

    try:
        general_threads = client.direct_threads(amount=50, box="general", thread_message_limit=1)
        match, titles = _match_group_thread(general_threads, target_lower)
        seen_titles.extend(titles)
        if match:
            return str(match.id)
    except Exception:
        pass

    try:
        pending_threads = client.direct_pending_inbox(amount=30)
        match, titles = _match_group_thread(pending_threads, target_lower)
        seen_titles.extend(titles)
        if match:
            try:
                client.direct_pending_approve(match.id)
            except Exception:
                pass
            return str(match.id)
    except Exception:
        pass

    unique_titles = list(dict.fromkeys(seen_titles))
    hint = f" Found groups: {', '.join(unique_titles[:10])}" if unique_titles else " No group threads found in inbox."
    raise RuntimeError(f'Instagram group "{group_title}" not found.{hint}')


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Send batch ChrisMaVerse dare reminder DMs and group announcements via Instagram."
    )
    parser.add_argument(
        "--tasks-stdin",
        action="store_true",
        help="Read JSON array of {username, kind, message} or {tasks, groupAnnouncements} from stdin",
    )
    args = parser.parse_args()

    if not args.tasks_stdin:
        print("--tasks-stdin must be provided.", file=sys.stderr)
        return 6

    try:
        payload = json.load(sys.stdin)
        if isinstance(payload, list):
            raw_tasks = [t for t in payload if isinstance(t, dict)]
            raw_groups = []
        elif isinstance(payload, dict):
            raw_tasks = [t for t in (payload.get("tasks") or []) if isinstance(t, dict)]
            raw_groups = [g for g in (payload.get("groupAnnouncements") or []) if isinstance(g, dict)]
        else:
            raw_tasks = []
            raw_groups = []
    except Exception as exc:
        print(f"Invalid JSON on stdin: {exc}", file=sys.stderr)
        return 6

    self_username = (os.getenv("IG_USERNAME") or "").lstrip("@").strip().lower()
    tasks = normalize_tasks(raw_tasks, self_username=self_username)
    group_announcements = normalize_group_announcements(raw_groups)

    if not tasks and not group_announcements:
        print(
            json.dumps(
                {
                    "results": [],
                    "summary": {
                        "total": 0,
                        "dmsSent": 0,
                        "dmsFailed": 0,
                    },
                    "groupResults": [],
                    "groupSummary": {
                        "total": 0,
                        "sent": 0,
                        "failed": 0,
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

    group_results = []
    groups_sent = 0
    groups_failed = 0

    for g_idx, g in enumerate(group_announcements):
        if tasks or g_idx > 0:
            time.sleep(random.uniform(1.5, 3.0))

        group_title = g["groupTitle"]
        explicit_tid = g["threadId"]
        message = g["message"]
        g_entry = {
            "groupTitle": group_title,
            "threadId": explicit_tid,
            "status": "unknown",
        }

        try:
            tid = resolve_group_thread_id(client, group_title, explicit_thread_id=explicit_tid)
            g_entry["threadId"] = tid
            client.direct_send(message, thread_ids=[int(tid)])
            groups_sent += 1
            g_entry["status"] = "sent"
        except Exception as exc:
            groups_failed += 1
            g_entry["status"] = "failed"
            g_entry["error"] = str(exc)
            print(f'Failed to send group DM to "{group_title or explicit_tid}": {exc}', file=sys.stderr)

        group_results.append(g_entry)

    print(
        json.dumps(
            {
                "results": results,
                "summary": {
                    "total": len(tasks),
                    "dmsSent": dms_sent,
                    "dmsFailed": dms_failed,
                },
                "groupResults": group_results,
                "groupSummary": {
                    "total": len(group_announcements),
                    "sent": groups_sent,
                    "failed": groups_failed,
                },
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
