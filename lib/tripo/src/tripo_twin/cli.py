#!/usr/bin/env python3
"""lib/tripo — the CLI.

    check                     what the account can do right now
    convert <image> --out X   one image → one 3D model
    balance                   the credit balance

Every verb has `--dry-run`, which spends nothing.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

try:
    from .core import convert_image, describe_client, resolve_api_key
except ImportError:  # pragma: no cover - direct-script invocation
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from tripo_twin.core import convert_image, describe_client, resolve_api_key  # type: ignore


def _log(msg: str) -> None:
    print(msg, flush=True)


def cmd_check(args: argparse.Namespace) -> int:
    info = describe_client()
    if args.json:
        print(json.dumps(info, indent=2, default=str))
    else:
        print(f"[tripo] sdk        : {info['sdk'] or 'not installed'}")
        print(f"[tripo] endpoint   : {info['base_url']}")
        print(f"[tripo] key        : {'present' if info['key_present'] else 'MISSING'} ({info['key_source']})")
        print(f"[tripo] key file   : {info['key_file']}")
        print(f"[tripo] balance    : {info['balance'] if info['balance'] is not None else 'unknown'}")
        if info["error"]:
            print(f"[tripo] problem    : {info['error']}")
    if not info["key_present"]:
        return 2
    return 0 if not info["error"] else 3


def cmd_convert(args: argparse.Namespace) -> int:
    record = convert_image(
        args.image,
        args.out,
        model_version=args.model,
        face_limit=args.face_limit,
        texture=not args.no_texture,
        smart_low_poly=args.smart_low_poly,
        dry_run=args.dry_run,
        log=_log,
    )
    if args.json:
        print(json.dumps(record, indent=2, default=str))
    else:
        if record.get("dry_run"):
            print("[tripo] dry run — nothing submitted")
            print(json.dumps(record.get("plan", {}), indent=2))
        else:
            print(f"[tripo] task   : {record.get('task_id')}")
            print(f"[tripo] model : {record.get('model_path')}")
            mesh = record.get("mesh") or {}
            if mesh:
                print(f"[tripo] bytes : {mesh.get('bytes')}")
                if mesh.get("declared_bytes"):
                    print(f"[tripo] glb   : version {mesh.get('glb_version')}, declares {mesh.get('declared_bytes')} bytes")
            if record.get("downloaded"):
                for k, v in (record["downloaded"].items() if isinstance(record["downloaded"], dict) else enumerate(record["downloaded"])):
                    print(f"[tripo] file  : {k} → {v}")
            if record.get("error"):
                print(f"[tripo] error : {record['error']}")
    if record.get("error"):
        return 3
    if not record.get("ok"):
        return 4
    return 0


def cmd_balance(args: argparse.Namespace) -> int:
    info = describe_client()
    if info.get("error"):
        print(f"[tripo] {info['error']}", file=sys.stderr)
        return 3
    print(json.dumps(info.get("balance"), indent=2, default=str))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="tripo", description="2D image → 3D model via the Tripo API")
    # --json is accepted BEFORE the subcommand...
    p.add_argument("--json", action="store_true", help="machine-readable output")
    sub = p.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("check", help="report the key, the endpoint and the balance")
    # ...and AFTER it, because that is where people type it.
    c.add_argument("--json", action="store_true", help="machine-readable output")
    c.set_defaults(func=cmd_check)

    v = sub.add_parser("convert", help="one image → one 3D model")
    v.add_argument("image", help="the source image")
    v.add_argument("--out", required=True, help="where the model file lands")
    v.add_argument("--model", default="v3.1-20260128", help="the model version (default: v3.1-20260128)")
    v.add_argument("--face-limit", type=int, default=None, help="cap the triangle count")
    v.add_argument("--no-texture", action="store_true", help="geometry only")
    v.add_argument("--smart-low-poly", action="store_true", help="retopologise the result")
    v.add_argument("--dry-run", action="store_true", help="print the plan and submit nothing")
    v.add_argument("--json", action="store_true", help="machine-readable output")
    v.set_defaults(func=cmd_convert)

    b = sub.add_parser("balance", help="the credit balance")
    b.add_argument("--json", action="store_true", help="machine-readable output")
    b.set_defaults(func=cmd_balance)
    return p


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    # argparse gives the SUBCOMMAND's --json its own default (False),
    # which would overwrite the parent's value. So the parent's is
    # captured separately and applied when the subcommand did not ask
    # for it.
    parent_json = False
    for a in (argv if argv is not None else sys.argv[1:]):
        if a == "--json":
            parent_json = True
    if not getattr(args, "json", False):
        args.json = parent_json
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
