#!/usr/bin/env python3
"""从 dockterm.png 生成 build/dockterm.ico。

必须这么生成：小尺寸（<=128）要用 BMP/DIB 编码，只有 256 才用 PNG。
PIL 直接 save ICO 会把所有尺寸都写成 PNG，Windows 任务栏/快捷方式那条路径
读 PNG 压缩的小图标会退回糊图（实测 32px 里图标是放大糊的）。

用法：python3 build/make-ico.py
"""
import struct
import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
SRC = HERE / "dockterm.png"
OUT = HERE / "dockterm.ico"
SIZES = [16, 24, 32, 48, 64, 128, 256]


def dib_entry(img: Image.Image) -> bytes:
    """32 位 BGRA DIB + 1bpp AND 掩码，高度字段是画面的两倍。"""
    w, h = img.size
    px = img.load()
    rows = []
    for y in range(h - 1, -1, -1):  # DIB 是自下而上
        row = bytearray()
        for x in range(w):
            r, g, b, a = px[x, y]
            row += bytes((b, g, r, a))
        rows.append(bytes(row))
    bits = b"".join(rows)
    mask_row_bytes = ((w + 31) // 32) * 4
    mask = b"".join(b"\x00" * mask_row_bytes for _ in range(h))  # 全 0：用 alpha 通道，不用掩码抠形
    header = struct.pack("<IiiHHIIiiII", 40, w, h * 2, 1, 32, 0, len(bits) + len(mask), 0, 0, 0, 0)
    return header + bits + mask


def png_entry(img: Image.Image) -> bytes:
    import io

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def main() -> int:
    src = Image.open(SRC).convert("RGBA")
    entries, blobs = [], []
    offset = 6 + 16 * len(SIZES)
    for size in SIZES:
        img = src.resize((size, size), Image.LANCZOS)
        blob = png_entry(img) if size == 256 else dib_entry(img)
        entries.append(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(blob), offset))
        blobs.append(blob)
        offset += len(blob)
    OUT.write_bytes(struct.pack("<HHH", 0, 1, len(SIZES)) + b"".join(entries) + b"".join(blobs))
    print(f"已生成 {OUT.name}：{len(SIZES)} 个尺寸，{OUT.stat().st_size} 字节")
    return 0


if __name__ == "__main__":
    sys.exit(main())
