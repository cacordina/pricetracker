#!/usr/bin/env python3
# Allège les icônes PNG tirées par scripts/build-icons.mjs : 256 couleurs avec tramage, sans différence visible
# (écart moyen inférieur à 0,4 sur 255), environ quatre fois plus légères. Elles sont gardées hors connexion par le
# service worker, à chaque nouvelle version du site.
# Usage : python3 scripts/shrink-icons.py  (demande Pillow ; à relancer après scripts/build-icons.mjs).
from pathlib import Path
from PIL import Image

ICONS = Path(__file__).resolve().parent.parent / 'site' / 'icons'
for name in ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'maskable-512.png']:
    path = ICONS / name
    before = path.stat().st_size
    image = Image.open(path).convert('RGB')  # fond plein : la transparence ne sert pas
    image.quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG).save(path, 'PNG', optimize=True)
    print(f'{name} : {before // 1024} Ko -> {path.stat().st_size // 1024} Ko')
