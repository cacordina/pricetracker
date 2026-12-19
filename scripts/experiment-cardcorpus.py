#!/usr/bin/env python3
"""Essai du modèle de reconnaissance de CardCorpus (DINOv3 ViT-S/16 affiné sur les cartes Pokémon,
https://github.com/cardcorpus/pokemon-card-scanner) face à l'empreinte actuelle, sur les mêmes cartes abîmées.

    pip install "cardcorpus-scanner @ git+https://github.com/cardcorpus/pokemon-card-scanner"
    node scripts/dump-degraded.mjs --data data --cache .images --out out/degraded
    python scripts/experiment-cardcorpus.py --cache .images --degraded out/degraded --out out

Le catalogue est notre propre catalogue (images de .images) passé dans le modèle : on ne mesure que la reconnaissance,
pas leur index. Écrit out/cardcorpus.md.
"""
import argparse, json, re, time
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from huggingface_hub import snapshot_download
from cardcorpus_scanner import tower
from cardcorpus_scanner.scanner import load_config, HUB_REPO

ap = argparse.ArgumentParser()
ap.add_argument("--cache", default=".images")
ap.add_argument("--degraded", default="out/degraded")
ap.add_argument("--out", default="out")
ap.add_argument("--batch", type=int, default=64)
args = ap.parse_args()
torch.set_num_threads(max(1, torch.get_num_threads()))

t0 = time.time()
log = lambda m: print(f"{m} ({time.time() - t0:.0f} s)", flush=True)
W = Path(snapshot_download(HUB_REPO, allow_patterns=["pipeline.json", "models/matcher.safetensors"]))
cfg = load_config(W)
matcher = tower.load(W / "models" / "matcher.safetensors", cfg["embedder"], "cpu").eval()
prep = tower.preprocess(cfg["embedder"])
size_mb = (W / "models" / "matcher.safetensors").stat().st_size / 1e6
params = sum(p.numel() for p in matcher.parameters()) / 1e6
log(f"modèle chargé : {params:.1f} M paramètres, {size_mb:.0f} Mo")

def embed(paths):
    out = []
    for i in range(0, len(paths), args.batch):
        imgs = []
        for p in paths[i:i + args.batch]:
            im = Image.open(p).convert("RGB")
            # comme le scanner de CardCorpus : la carte redressée à 384 x 536 avant le prétraitement
            imgs.append(prep(im.resize((384, 536), Image.BICUBIC)))
        with torch.no_grad():
            f = matcher(torch.stack(imgs))
        out.append(torch.nn.functional.normalize(f.float(), dim=-1))
    return torch.cat(out)

files = sorted(f for f in Path(args.cache).iterdir() if re.match(r"^\d+-0\.(webp|jpg)$", f.name))
ok_files, ids = [], []
for f in files:
    try:
        Image.open(f).verify(); ok_files.append(f); ids.append(int(f.name.split("-")[0]))
    except Exception:
        pass
cat = embed(ok_files)
ids = np.array(ids)
log(f"catalogue : {len(ids)} cartes")

hashes = json.loads((Path(args.degraded) / "hash.json").read_text())
rows = []
for sit in hashes["situations"]:
    paths = sorted((Path(args.degraded) / sit["key"]).glob("*.png"))
    want = np.array([int(p.stem) for p in paths])
    q = embed(paths)
    top = torch.topk(q @ cat.T, 3, dim=1).indices.numpy()
    got = ids[top]
    rows.append((sit, (got[:, 0] == want).mean(), (got == want[:, None]).any(1).mean()))
    log(sit["name"])

# durée d'un calcul seul (une image, comme le téléphone), sur le processeur du serveur
x = prep(Image.new("RGB", (384, 536))).unsqueeze(0)
with torch.no_grad():
    for _ in range(3): matcher(x)
    t = time.time()
    for _ in range(20): matcher(x)
ms = (time.time() - t) / 20 * 1000

pct = lambda v: f"{v * 100:.1f} %"
md = ["# Modèle CardCorpus (DINOv3 ViT-S/16 affiné sur les cartes) face à l'empreinte actuelle", "",
      f"{len(ids)} cartes au catalogue, {hashes['sample']} cartes abîmées par situation. Carte trouvée en tête / parmi les 3 premières.",
      f"Modèle : {params:.1f} M paramètres, {size_mb:.0f} Mo ; une image : {ms:.0f} ms (serveur, processeur, PyTorch).", "",
      "| image | empreinte actuelle | CardCorpus |", "|---|---:|---:|",
      *[f"| {s['name']} | {pct(s['top1'])} / {pct(s['top3'])} | {pct(a)} / {pct(b)} |" for s, a, b in rows], ""]
Path(args.out).mkdir(parents=True, exist_ok=True)
(Path(args.out) / "cardcorpus.md").write_text("\n".join(md))
print("\n".join(md))
