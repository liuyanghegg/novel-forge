#!/usr/bin/env python3
"""统计各目录的代码量，用于评估迁移成本。"""
import os

TARGETS = ["src/domain", "src/db", "src/agent", "src/prompts", "src/export", "src/lib", "src/components", "app"]


def walk(root: str) -> tuple[int, int]:
    files = 0
    lines = 0
    for base, _dirs, names in os.walk(root):
        for name in names:
            if not (name.endswith(".ts") or name.endswith(".tsx")):
                continue
            files += 1
            try:
                with open(os.path.join(base, name), encoding="utf-8") as handle:
                    lines += sum(1 for _ in handle)
            except OSError:
                pass
    return files, lines


def main() -> None:
    total_files = total_lines = 0
    for target in TARGETS:
        if not os.path.isdir(target):
            continue
        files, lines = walk(target)
        total_files += files
        total_lines += lines
        print(f"{target:<18} {files:>4} 文件  {lines:>6} 行")
    print(f"{'合计':<18} {total_files:>4} 文件  {total_lines:>6} 行")


if __name__ == "__main__":
    main()