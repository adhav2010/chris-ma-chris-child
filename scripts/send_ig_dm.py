#!/usr/bin/env python3
"""
Optional instagrapi DM sender for ChrisMaVerse.
Reads credentials from environment variables and sends a dare DM
from the dedicated Chris Ma Chris Child Instagram account.
"""
import argparse
import sys

from ig_client import get_logged_in_client


def main() -> int:
    parser = argparse.ArgumentParser(description="Send a Chris Ma dare DM via Instagram.")
    parser.add_argument("--to", required=True, help="Target Instagram username (without @)")
    parser.add_argument("--message", required=True, help="Message body to send")
    args = parser.parse_args()

    client = get_logged_in_client()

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
