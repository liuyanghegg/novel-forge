#!/usr/bin/env python3
"""极简 MCP 客户端：python3 mcp_call.py <tool> '<json-args>' [--raw]"""
import json
import sys
import urllib.request

URL = "http://127.0.0.1:8787/mcp"


def call(tool: str, args: dict, timeout: int = 120) -> dict:
    body = json.dumps(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": tool, "arguments": args},
        }
    ).encode()
    req = urllib.request.Request(
        URL,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        payload = json.loads(resp.read().decode())
    result = payload.get("result", {})
    structured = result.get("structuredContent")
    if structured is not None:
        return structured
    content = result.get("content") or []
    if content and content[0].get("type") == "text":
        try:
            return json.loads(content[0]["text"])
        except json.JSONDecodeError:
            return {"raw": content[0]["text"]}
    return payload


def main() -> None:
    if len(sys.argv) < 2:
        print("usage: mcp_call.py <tool> '<json>' [--items|--text]", file=sys.stderr)
        sys.exit(2)
    tool = sys.argv[1]
    args = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    mode = sys.argv[3] if len(sys.argv) > 3 else ""
    data = call(tool, args)
    if mode == "--items":
        payload = data.get("data") or {}
        items = payload.get("items") or []
        print(f"ok={data.get('ok')} count={len(items)}")
        for it in items:
            name = it.get("path") or it.get("name") or it.get("locator") or ""
            extra = it.get("uncompressedSize") or it.get("size") or ""
            print(f"{extra}\t{name}")
        more = payload.get("nextCursor") or payload.get("cursor")
        if more:
            print(f"nextCursor={more}")
        return
    if mode == "--text":
        payload = data.get("data") or {}
        print(payload.get("text") or payload.get("content") or json.dumps(payload, ensure_ascii=False))
        return
    if mode == "--hits":
        payload = data.get("data") or {}
        for hit in payload.get("hits") or []:
            inner = hit.get("hit") or {}
            loc = hit.get("locator", "")
            for s in inner.get("matchedStrings") or []:
                print(f"{loc}\t{s.get('text')}")
        more = payload.get("nextCursor")
        if more:
            print(f"nextCursor={more}")
        return
    if mode == "--outline":
        payload = data.get("data") or {}
        print("class:", payload.get("javaName"), "super:", payload.get("super"))
        for field in payload.get("fields") or []:
            print(f"FIELD  {field.get('access'):<22} {field.get('name')} = {field.get('constantValue')}")
        for m in payload.get("methods") or []:
            print(f"METHOD {m.get('access'):<22} {m.get('name')}{m.get('sig')}")
        return
    print(json.dumps(data, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()