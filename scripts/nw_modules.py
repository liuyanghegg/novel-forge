#!/usr/bin/env python3
"""列出 bundle 里的源码模块（esbuild 的 // src/... 分节注释）。"""
import json
import re
import sys

sys.path.insert(0, "scripts")
from mcp_call import call  # noqa: E402


def main() -> None:
    path = sys.argv[1] if len(sys.argv) > 1 else "nw-bundle.js"
    data = call(
        "mt_file_search_text",
        {
            "path": path,
            "encoding": "utf-8",
            "pattern": r"// src/[A-Za-z0-9_./-]+\.js",
            "patternType": "regex",
            "caseSensitive": False,
            "contextBefore": 0,
            "contextAfter": 0,
            "limit": 200,
            "maxChars": 20000,
            "cursor": "",
        },
    )
    payload = data.get("data") or {}
    mods = []
    for block in payload.get("blocks") or []:
        match = re.search(r"//\s*(src/\S+)", block.get("text") or "")
        if match:
            mods.append(match.group(1))
    print("modules:", len(mods))
    for name in mods:
        print("-", name)
    print("matchedLines:", payload.get("matchedLines"))


if __name__ == "__main__":
    main()