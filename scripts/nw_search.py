#!/usr/bin/env python3
"""在手机端文件里批量搜关键词：python3 nw_search.py <path> <pat1> <pat2> ..."""
import json
import sys

sys.path.insert(0, "scripts")
from mcp_call import call  # noqa: E402


def search(path: str, pattern: str, limit: int = 8) -> dict:
    return call(
        "mt_file_search_text",
        {
            "path": path,
            "encoding": "utf-8",
            "pattern": pattern,
            "patternType": "literal",
            "caseSensitive": False,
            "contextBefore": 0,
            "contextAfter": 0,
            "limit": limit,
            "maxChars": 4000,
            "cursor": "",
        },
    )


def main() -> None:
    path = sys.argv[1]
    for pattern in sys.argv[2:]:
        data = search(path, pattern)
        payload = data.get("data") or {}
        hits = payload.get("blocks") or []
        print(f"### {pattern}  hits={len(hits)} (lines: {payload.get('matchedLines')})")
        for block in hits[:8]:
            text = (block.get("text") or "").strip()
            if len(text) > 220:
                text = text[:220] + "…"
            print(f"  L{block.get('startLine')}: {text}")
        print()


if __name__ == "__main__":
    main()