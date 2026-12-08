#!/usr/bin/env python3
"""
Read incoming Instagram DMs via instagrapi for ChrisMaVerse dare completions.
Reads a JSON payload from stdin:
  { "handles": ["user1", ...], "seenMessageIds": ["..."], "threadLimit": 25 }
Prints JSON to stdout:
  { "messages": [...], "threadsChecked": 0, "errors": [] }
"""
import argparse
import json
import os
import sys
from datetime import timezone

from ig_client import get_logged_in_client


def _to_iso_utc(dt) -> str:
    if dt is None:
        return ""
    if getattr(dt, "tzinfo", None) is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    return dt.isoformat()


def _extract_messages_from_threads(
    threads,
    self_user_id: str,
    target_handles: set[str],
    seen_ids: set[str],
    seen_output_ids: set[str],
    from_pending: bool,
    client,
    errors: list[str],
):
    collected = []
    for thread in threads or []:
        if getattr(thread, "is_group", False):
            continue

        users = getattr(thread, "users", None) or []
        pk_to_username = {}
        for u in users:
            pk = str(getattr(u, "pk", "") or "")
            uname = str(getattr(u, "username", "") or "").lstrip("@").strip().lower()
            if pk and pk != self_user_id and uname:
                pk_to_username[pk] = uname

        if not pk_to_username:
            continue

        if target_handles and not any(uname in target_handles for uname in pk_to_username.values()):
            continue

        if from_pending:
            try:
                client.direct_pending_approve(thread.id)
            except Exception as exc:
                errors.append(f"pending_approve({thread.id}): {exc}")

        raw_messages = list(getattr(thread, "messages", None) or [])
        # Reverse so messages are processed oldest -> newest
        for msg in reversed(raw_messages):
            msg_id = str(getattr(msg, "id", "") or "")
            if not msg_id or msg_id in seen_ids or msg_id in seen_output_ids:
                continue

            if getattr(msg, "is_sent_by_viewer", False):
                continue

            sender_pk = str(getattr(msg, "user_id", "") or "")
            if sender_pk == self_user_id:
                continue

            sender_username = pk_to_username.get(sender_pk, "")
            if not sender_username and len(pk_to_username) == 1:
                sender_username = next(iter(pk_to_username.values()))

            if not sender_username:
                continue
            if target_handles and sender_username not in target_handles:
                continue

            text = str(getattr(msg, "text", None) or "").strip()
            has_media = bool(
                getattr(msg, "media", None)
                or getattr(msg, "visual_media", None)
                or getattr(msg, "clip", None)
            )
            item_type = str(getattr(msg, "item_type", "") or "")

            seen_output_ids.add(msg_id)
            collected.append(
                {
                    "id": msg_id,
                    "threadId": str(getattr(thread, "id", "") or ""),
                    "username": sender_username,
                    "text": text,
                    "itemType": item_type,
                    "hasMedia": has_media,
                    "timestamp": _to_iso_utc(getattr(msg, "timestamp", None)),
                    "fromPendingInbox": from_pending,
                }
            )
    return collected


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Fetch incoming Instagram DMs for ChrisMaVerse dare completions."
    )
    parser.add_argument(
        "--payload-stdin",
        action="store_true",
        help="Read JSON payload from stdin",
    )
    args = parser.parse_args()

    payload = {}
    if args.payload_stdin:
        try:
            loaded = json.load(sys.stdin)
            if isinstance(loaded, dict):
                payload = loaded
        except Exception as exc:
            print(f"Invalid JSON on stdin: {exc}", file=sys.stderr)
            return 6

    self_username = (os.getenv("IG_USERNAME") or "").lstrip("@").strip().lower()
    target_handles = {
        str(h).lstrip("@").strip().lower()
        for h in (payload.get("handles") or [])
        if str(h).strip()
    }
    target_handles.discard(self_username)

    seen_ids = {str(mid) for mid in (payload.get("seenMessageIds") or []) if mid}
    thread_limit = max(5, min(int(payload.get("threadLimit") or 25), 50))

    client = get_logged_in_client()
    self_user_id = str(getattr(client, "user_id", "") or "")

    errors = []
    messages = []
    seen_output_ids: set[str] = set()
    threads_checked = 0

    try:
        inbox_threads = client.direct_threads(amount=thread_limit, thread_message_limit=10)
        threads_checked += len(inbox_threads or [])
        messages.extend(
            _extract_messages_from_threads(
                inbox_threads,
                self_user_id,
                target_handles,
                seen_ids,
                seen_output_ids,
                False,
                client,
                errors,
            )
        )
    except Exception as exc:
        errors.append(f"direct_threads: {exc}")

    try:
        pending_threads = client.direct_pending_inbox(amount=15)
        threads_checked += len(pending_threads or [])
        messages.extend(
            _extract_messages_from_threads(
                pending_threads,
                self_user_id,
                target_handles,
                seen_ids,
                seen_output_ids,
                True,
                client,
                errors,
            )
        )
    except Exception as exc:
        errors.append(f"direct_pending_inbox: {exc}")

    print(
        json.dumps(
            {
                "messages": messages,
                "threadsChecked": threads_checked,
                "errors": errors,
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
