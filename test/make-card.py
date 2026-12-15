#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""Creates a simulated Sony a6000 SD card with real JPEGs/EXIF for integration tests.

Usage: make-card.py TARGET_DIR   (time zone via TZ, e.g. TZ=Europe/Berlin)
Requires: Pillow, piexif, ffmpeg
"""
import io, os, struct, subprocess, sys, time, datetime
import piexif
from PIL import Image, ImageDraw

root = sys.argv[1]
dcim = os.path.join(root, 'DCIM', '100MSDCF')
clip = os.path.join(root, 'PRIVATE', 'M4ROOT', 'CLIP')
thm = os.path.join(root, 'PRIVATE', 'M4ROOT', 'THMBNL')
for d in (dcim, clip, thm):
    os.makedirs(d, exist_ok=True)


def local_ts(s):
    return time.mktime(datetime.datetime.strptime(s, '%Y-%m-%d %H:%M:%S').timetuple())


def picture(color, text):
    im = Image.new('RGB', (1600, 1067), color)
    ImageDraw.Draw(im).text((40, 40), text, fill=(255, 255, 255))
    return im


def thumb_bytes(im):
    b = io.BytesIO()
    im.resize((160, 120)).save(b, 'JPEG', quality=70)
    return b.getvalue()


def jpeg(name, color, exif_date, mtime, orientation=1):
    im = picture(color, name)
    zeroth = {piexif.ImageIFD.Make: b'SONY', piexif.ImageIFD.Model: b'ILCE-6000', piexif.ImageIFD.Orientation: orientation}
    ex = {}
    if exif_date:
        ex[piexif.ExifIFD.DateTimeOriginal] = exif_date.replace('-', ':').encode()
        zeroth[piexif.ImageIFD.DateTime] = exif_date.replace('-', ':').encode()
    data = piexif.dump({'0th': zeroth, 'Exif': ex, '1st': {piexif.ImageIFD.JPEGInterchangeFormat: 0,
                        piexif.ImageIFD.JPEGInterchangeFormatLength: 0}, 'thumbnail': thumb_bytes(im)})
    p = os.path.join(dcim, name)
    im.save(p, 'JPEG', exif=data, quality=85)
    os.utime(p, (local_ts(mtime), local_ts(mtime)))
    return p


def arw(name, color, exif_date, mtime):
    """TIFF structure like Sony ARW (IFD0 with model, preview image, Exif IFD with capture date)."""
    th = thumb_bytes(picture(color, name))
    model, dto = b'ILCE-6000\0', exif_date.replace('-', ':').encode() + b'\0'
    e = '<'
    ifd0 = [(0x010f, 2, 5, 0), (0x0110, 2, len(model), 0), (0x0201, 4, 1, 0), (0x0202, 4, 1, len(th)), (0x8769, 4, 1, 0)]
    ifd0_len = 2 + 12 * len(ifd0) + 4
    exif_off = 8 + ifd0_len
    data_off = exif_off + 2 + 12 + 4
    make_off, model_off = data_off, data_off + 5
    dto_off = model_off + len(model)
    th_off = dto_off + len(dto)
    ifd0 = [(0x010f, 2, 5, make_off), (0x0110, 2, len(model), model_off), (0x0201, 4, 1, th_off),
            (0x0202, 4, 1, len(th)), (0x8769, 4, 1, exif_off)]
    b = b'II' + struct.pack(e + 'HI', 42, 8)
    b += struct.pack(e + 'H', len(ifd0)) + b''.join(struct.pack(e + 'HHII', *x) for x in ifd0) + struct.pack(e + 'I', 0)
    b += struct.pack(e + 'H', 1) + struct.pack(e + 'HHII', 0x9003, 2, len(dto), dto_off) + struct.pack(e + 'I', 0)
    b += b'SONY\0' + model + dto + th + os.urandom(400_000)
    p = os.path.join(dcim, name)
    open(p, 'wb').write(b)
    os.utime(p, (local_ts(mtime), local_ts(mtime)))
    return p


# Day 1: 2025-07-14 – RAW+JPG pair and a portrait picture
jpeg('DSC00001.JPG', (180, 60, 40), '2025-07-14 10:30:15', '2025-07-14 10:30:15')
arw('DSC00001.ARW', (180, 60, 40), '2025-07-14 10:30:15', '2025-07-14 10:30:15')
jpeg('DSC00002.JPG', (40, 120, 60), '2025-07-14 16:45:00', '2025-07-14 16:45:00', orientation=6)
# Day 2: 2025-07-15 – one picture WITHOUT an EXIF date (file date 18:00 only) and one with
jpeg('DSC00003.JPG', (40, 60, 180), None, '2025-07-15 18:00:00')
jpeg('DSC00004.JPG', (120, 120, 40), '2025-07-15 19:10:00', '2025-07-15 19:10:00')
# Day 3: 2025-07-16 – video + photo + RAW only (ARW, no JPG), plus a Sony thumbnail that must be skipped
mp4 = os.path.join(clip, 'C0001.MP4')
subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=2',
                '-pix_fmt', 'yuv420p', '-map_metadata', '-1', mp4], check=True)
os.utime(mp4, (local_ts('2025-07-16 12:00:00'), local_ts('2025-07-16 12:00:00')))
jpeg('DSC00005.JPG', (200, 200, 200), '2025-07-16 12:05:00', '2025-07-16 12:05:00')
arw('DSC00006.ARW', (150, 40, 150), '2025-07-16 12:10:00', '2025-07-16 12:10:00')
Image.new('RGB', (160, 120)).save(os.path.join(thm, 'C0001T01.JPG'))
print(root)
