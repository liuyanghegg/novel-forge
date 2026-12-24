#!/usr/bin/env python3
"""列出 index.html 里的页面 id（功能屏）。"""
import json
import re
import sys

sys.path.insert(0, "scripts")
from mcp_call import call  # noqa: E402


def main() -> None:
    path = sys.argv[1] if len(sys.argv) > 1 else "nw-index.html"
    data = call(
        "mt_file_search_text",
        {
            "path": path,
            "encoding": "utf-8",
            "pattern": r'id="page-[a-z-]+"',
            "patternType": "regex",
            "caseSensitive": False,
            "contextBefore": 0,
            "contextAfter": 0,
            "limit": 120,
            "maxChars": 16000,
            "cursor": "",
        },
    )
    payload = data.get("data") or {}
    seen = []
    for block in payload.get("blocks") or []:
        for match in re.finditer(r'id="(page-[a-z-]+)"', block.get("text") or ""):
            name = match.group(1)
            if name not in seen:
                seen.append(name)
    print("pages:", len(seen))
    for name in seen:
        print("-", name)
    print("matchedLines:", payload.get("matchedLines"))


if __name__ == "__main__":
    main()