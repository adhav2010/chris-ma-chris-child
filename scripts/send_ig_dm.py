#!/usr/bin/env python3
"""
Optional instagrapi DM sender for ChrisMaVerse.
Reads credentials from environment variables and sends a dare DM
from the dedicated Chris Ma Chris Child Instagram account.
"""
import argparse
import os
import sys
from pathlib import Path

try:
    from instagrapi import Client
except ImportError:
    print("instagrapi is not installed. Run: pip install instagrapi", file=sys.stderr)
    sys.exit(2)


def main() -> int:
    parser = argparse.ArgumentParser(description="Send a Chris Ma dare DM via Instagram.")
    parser.add_argument("--to", required=True, help="Target Instagram username (without @)")
    parser.add_argument("--message", required=True, help="Message body to send")
    args = parser.parse_args()

    username = (os.getenv("IG_USERNAME") or "").strip()
    password = (os.getenv("IG_PASSWORD") or "").strip()
    session_file = Path(os.getenv("IG_SESSION_FILE") or "./data/ig_session.json")

    if not username or not password:
        print("IG_USERNAME and IG_PASSWORD must be set for IG_MODE=instagrapi", file=sys.stderr)
        return 3

    client = Client()
    client.delay_range = [1, 3]

    if session_file.exists():
        try:
            client.load_settings(str(session_file))
        except Exception:
            pass

    try:
        client.login(username, password)
        session_file.parent.mkdir(parents=True, exist_ok=True)
        client.dump_settings(str(session_file))
    except Exception as exc:
        print(f"Instagram login failed: {exc}", file=sys.stderr)
        return 4

    target_username = args.to.lstrip("@").strip()
    try:
        user_id = client.user_id_from_username(target_username)
        client.direct_send(args.message, [int(user_id)])
        print(f"DM sent to @{target_username}")
        return 0
    except Exception as exc:
        print(f"Failed to send DM to @{target_username}: {exc}", file=sys.stderr)
        return 5


if __name__ == "__main__":
    raise SystemExit(main())
