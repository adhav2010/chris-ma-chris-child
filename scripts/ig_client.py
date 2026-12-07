#!/usr/bin/env python3
"""
Shared instagrapi client/session helper for ChrisMaVerse.

Supports:
  - Persisted session files (`IG_SESSION_FILE`, default `./data/ig_session.json`)
  - Cloud-friendly pre-authenticated sessions (`IG_SESSION_B64`, `IG_SESSION_JSON`,
    or `IG_SESSION_ID` browser cookie)
  - Automatic TOTP 2FA codes (`IG_2FA_SECRET`) for Authenticator App 2FA
  - Local CLI (`python3 scripts/ig_client.py --interactive --print-b64` or
    `--sessionid "<cookie>" --print-b64`) to export a Render-ready session string.
"""
import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import struct
import sys
import time
import urllib.parse
from pathlib import Path

try:
    from instagrapi import Client
    from instagrapi.exceptions import TwoFactorRequired
except ImportError:
    print("instagrapi is not installed. Run: pip install instagrapi", file=sys.stderr)
    sys.exit(2)


def generate_totp(secret: str, interval: int = 30, digits: int = 6) -> str:
    """Generate a standard RFC 6238 TOTP code from a Base32 authenticator secret."""
    cleaned = re.sub(r"[\s-]+", "", secret or "").upper()
    if not cleaned:
        return ""
    padding = (-len(cleaned)) % 8
    try:
        key = base64.b32decode(cleaned + ("=" * padding), casefold=True)
    except Exception as exc:
        raise ValueError(f"Invalid IG_2FA_SECRET Base32 key: {exc}") from exc
    counter = int(time.time() // interval)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % (10**digits)
    return str(code_int).zfill(digits)


def _load_env_session_dict() -> dict | None:
    """Parse IG_SESSION_B64 or IG_SESSION_JSON if provided in the environment."""
    b64_val = (os.getenv("IG_SESSION_B64") or "").strip()
    if b64_val:
        try:
            decoded = base64.b64decode(b64_val).decode("utf-8")
            parsed = json.loads(decoded)
            if isinstance(parsed, dict):
                return parsed
        except Exception as exc:
            print(f"Warning: invalid IG_SESSION_B64 ignored: {exc}", file=sys.stderr)

    json_val = (os.getenv("IG_SESSION_JSON") or "").strip()
    if json_val:
        try:
            parsed = json.loads(json_val)
            if isinstance(parsed, dict):
                return parsed
        except Exception as exc:
            print(f"Warning: invalid IG_SESSION_JSON ignored: {exc}", file=sys.stderr)

    return None


def _normalize_session_id(raw_session_id: str) -> str:
    cleaned = urllib.parse.unquote((raw_session_id or "").strip()).strip('"').strip("'")
    return cleaned


def _save_session(client: Client, session_file: Path) -> None:
    """Atomically persist instagrapi settings to disk."""
    session_file.parent.mkdir(parents=True, exist_ok=True)
    tmp_session = session_file.with_suffix(".json.tmp")
    client.dump_settings(str(tmp_session))
    os.replace(tmp_session, session_file)


def _resolve_verification_code(explicit_code: str = "") -> str:
    code = (explicit_code or "").strip()
    if code:
        return code
    totp_secret = (os.getenv("IG_2FA_SECRET") or "").strip()
    if totp_secret:
        return generate_totp(totp_secret)
    return ""


def _authenticate_with_settings(
    client: Client,
    username: str,
    password: str,
    verification_code: str,
    session_id: str,
) -> bool:
    """Try authenticating using already-loaded settings; return True if authenticated."""
    if not client.user_id:
        return False
    try:
        client.account_info()
        return True
    except Exception:
        if session_id:
            try:
                client.login_by_sessionid(session_id)
                return True
            except Exception:
                pass
        if username and password:
            client.login(username, password, verification_code=verification_code)
            return True
        return False


def _login_with_credentials(
    client: Client,
    username: str,
    password: str,
    verification_code: str,
    interactive: bool,
) -> None:
    """Log in with username/password (+ optional 2FA), falling back to legacy flow if CAA fails."""
    code = verification_code
    try:
        try:
            client.login(username, password, verification_code=code)
        except TypeError:
            # instagrapi 3.x CAA preflight/encryption can raise TypeError (e.g. int(None));
            # fall back to legacy accounts/login/ flow
            client.login_legacy(username, password, verification_code=code)
    except TwoFactorRequired:
        if not interactive:
            raise
        prompted_code = input("Enter Instagram 2FA verification code: ").strip()
        if not prompted_code:
            raise
        try:
            client.login(username, password, verification_code=prompted_code)
        except TypeError:
            client.login_legacy(username, password, verification_code=prompted_code)


def get_logged_in_client(
    verification_code: str = "",
    interactive: bool = False,
    explicit_session_id: str = "",
) -> Client:
    """Create and authenticate an instagrapi Client from environment variables."""
    username = (os.getenv("IG_USERNAME") or "").strip()
    password = (os.getenv("IG_PASSWORD") or "").strip()
    session_file = Path(os.getenv("IG_SESSION_FILE") or "./data/ig_session.json")
    session_id = _normalize_session_id(explicit_session_id or os.getenv("IG_SESSION_ID") or "")

    env_settings = _load_env_session_dict()
    has_session_source = session_file.exists() or env_settings is not None or bool(session_id)
    if (not username or not password) and not has_session_source:
        print(
            "Set IG_USERNAME + IG_PASSWORD (and optional IG_2FA_SECRET) or IG_SESSION_B64 / IG_SESSION_JSON / IG_SESSION_ID for IG_MODE=instagrapi",
            file=sys.stderr,
        )
        sys.exit(3)

    client = Client()
    client.delay_range = [1, 3]

    try:
        resolved_code = _resolve_verification_code(verification_code)
    except ValueError as exc:
        print(f"Instagram login failed: {exc}", file=sys.stderr)
        sys.exit(4)

    authenticated = False

    # 1) Try existing on-disk session file first (unless explicit --sessionid was given)
    if not explicit_session_id and session_file.exists():
        try:
            client.load_settings(str(session_file))
            authenticated = _authenticate_with_settings(
                client, username, password, resolved_code, session_id
            )
        except Exception:
            authenticated = False

    # 2) Try cloud/env session (IG_SESSION_B64 / IG_SESSION_JSON)
    if not explicit_session_id and not authenticated and env_settings is not None:
        try:
            client = Client()
            client.delay_range = [1, 3]
            client.set_settings(env_settings)
            authenticated = _authenticate_with_settings(
                client, username, password, resolved_code, session_id
            )
        except Exception:
            authenticated = False

    # 3) Try IG_SESSION_ID (browser sessionid cookie) — avoids password/2FA/encryption endpoints
    if not authenticated and session_id:
        try:
            client = Client()
            client.delay_range = [1, 3]
            client.login_by_sessionid(session_id)
            authenticated = True
        except Exception as exc:
            if not username or not password:
                print(f"Instagram login failed (IG_SESSION_ID): {exc}", file=sys.stderr)
                sys.exit(4)

    # 4) Fresh username/password (+ 2FA) login
    if not authenticated:
        try:
            client = Client()
            client.delay_range = [1, 3]
            if not username or not password:
                raise RuntimeError("Saved session expired and IG_USERNAME/IG_PASSWORD are not set.")
            _login_with_credentials(client, username, password, resolved_code, interactive)
            authenticated = True
        except Exception as exc:
            print(f"Instagram login failed: {exc}", file=sys.stderr)
            sys.exit(4)

    try:
        _save_session(client, session_file)
    except Exception as exc:
        print(f"Warning: logged in, but could not write session file {session_file}: {exc}", file=sys.stderr)

    return client


def _load_dotenv_if_present(dotenv_path: Path) -> None:
    """Lightweight .env loader for standalone CLI usage without extra dependencies."""
    if not dotenv_path.exists():
        return
    for raw_line in dotenv_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Authenticate ChrisMaVerse Instagram account and optionally export session for Render."
    )
    parser.add_argument("--code", default="", help="One-time 2FA verification code")
    parser.add_argument(
        "--sessionid",
        default="",
        help="Instagram sessionid cookie value (bypasses password/2FA login)",
    )
    parser.add_argument(
        "--interactive",
        action="store_true",
        help="Prompt for a 2FA code in the terminal if Instagram requests one",
    )
    parser.add_argument(
        "--print-b64",
        action="store_true",
        help="Print base64-encoded session for Render's IG_SESSION_B64 env var",
    )
    parser.add_argument(
        "--print-json",
        action="store_true",
        help="Print compact JSON session for Render's IG_SESSION_JSON env var",
    )
    args = parser.parse_args()

    _load_dotenv_if_present(Path(__file__).resolve().parent.parent / ".env")
    client = get_logged_in_client(
        verification_code=args.code,
        interactive=args.interactive,
        explicit_session_id=args.sessionid,
    )
    session_file = Path(os.getenv("IG_SESSION_FILE") or "./data/ig_session.json")
    print(f"Authenticated! Session saved to {session_file}", file=sys.stderr)

    if args.print_b64 or args.print_json:
        raw_json = json.dumps(client.get_settings(), separators=(",", ":"))
        if args.print_b64:
            encoded = base64.b64encode(raw_json.encode("utf-8")).decode("ascii")
            print("\nIG_SESSION_B64=" + encoded)
        if args.print_json:
            print("\nIG_SESSION_JSON=" + raw_json)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
