#!/usr/bin/env python3
"""Le modèle de reconnaissance de CardCorpus (DINOv3 ViT-S/16 affiné sur les cartes Pokémon,
https://github.com/cardcorpus/pokemon-card-scanner) préparé pour le navigateur, et mesuré en second recours de
l'empreinte actuelle sur les mêmes cartes abîmées.

    pip install "cardcorpus-scanner @ git+https://github.com/cardcorpus/pokemon-card-scanner" onnxruntime onnx
    node scripts/dump-degraded.mjs --data data --cache .images --out out/degraded
    python scripts/experiment-cardcorpus.py --cache .images --degraded out/degraded --out out

1. Export ONNX, puis poids sur 8 bits (quantification dynamique) : le fichier que le navigateur téléchargera.
2. Prétraitement du navigateur : carte redressée directement à 224 x 313, carré central 224 x 224.
3. Vecteurs du catalogue (notre catalogue, pas leur index), stockés de trois façons : 512 flottants, ACP 128 sur 8 bits,
   512 bits (signes).
4. Second recours : l'empreinte d'abord ; si elle n'accepte rien, le modèle, accepté si similarité >= t et écart >= m.
Écrit out/cardcorpus.md et out/cardcorpus/ (modèle, vecteurs du catalogue, licences).
"""
import argparse, json, re, shutil, time
from pathlib import Path

import numpy as np
import torch
import onnxruntime as ort
from onnxruntime.quantization import quantize_dynamic, QuantType
from PIL import Image
from huggingface_hub import snapshot_download
from cardcorpus_scanner import tower
from cardcorpus_scanner.scanner import load_config, HUB_REPO
from cardcorpus_scanner.runtime import to_onnx

ap = argparse.ArgumentParser()
ap.add_argument("--cache", default=".images")
ap.add_argument("--degraded", default=None, help="cartes abîmées (dump-degraded.mjs) : mesure ; sans : fichiers du site seuls")
ap.add_argument("--previous", default=None, help="dossier publié précédent (data/cardcorpus) : son modèle est repris si les poids n'ont pas changé")
ap.add_argument("--out", default="out")
ap.add_argument("--batch", type=int, default=32)
args = ap.parse_args()

t0 = time.time()
log = lambda m: print(f"{m} ({time.time() - t0:.0f} s)", flush=True)
W = Path(snapshot_download(HUB_REPO, allow_patterns=["pipeline.json", "models/matcher.safetensors", "README.md", "LICENSE*", "*.md"]))
cfg = load_config(W)
spec = cfg["embedder"]
out = Path(args.out) / "cardcorpus"
out.mkdir(parents=True, exist_ok=True)
for f in W.iterdir():
    if f.is_file() and (f.name.upper().startswith("LICENSE") or f.name == "README.md"):
        shutil.copy(f, out / f"cardcorpus-{f.name}")

# ---------- 1. ONNX, puis 8 bits (ou le modèle déjà publié, si les poids sont les mêmes : pas de nouveau fichier) ----------
upstream = W.name  # révision du dépôt Hugging Face (dossier du cache)
int8 = out / "matcher-int8.onnx"
prev = Path(args.previous) if args.previous else None
prev_spec = json.loads((prev / "spec.json").read_text()) if prev and (prev / "spec.json").exists() else {}
if prev_spec.get("upstream") == upstream and (prev / "matcher-int8.onnx").exists():
    shutil.copy(prev / "matcher-int8.onnx", int8)
    log("modèle repris de la publication précédente")
else:
    matcher = tower.load(W / "models" / "matcher.safetensors", spec, "cpu").eval()
    example = torch.zeros(4, 3, 224, 224)
    if to_onnx(matcher, "matcher", example, {0: "batch"}, folder=out / "fp32") is None:
        raise SystemExit("export ONNX refusé")
    fp32 = next((out / "fp32").glob("matcher-*.onnx"))
    quantize_dynamic(str(fp32), str(int8), weight_type=QuantType.QInt8, per_channel=True)  # par canal : +1 point (experiment-cardcorpus-variants.py)
    shutil.rmtree(out / "fp32")
size_mb = int8.stat().st_size / 1e6
so = ort.SessionOptions()
so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
sess = ort.InferenceSession(str(int8), so, providers=["CPUExecutionProvider"])
log(f"modèle 8 bits : {size_mb:.1f} Mo")

# ---------- 2. prétraitement du navigateur ----------
MEAN = np.array(spec["mean"], dtype=np.float32)[:, None, None]
STD = np.array(spec["std"], dtype=np.float32)[:, None, None]

def prep(im):
    a = np.asarray(im.convert("RGB").resize((224, 313), Image.BILINEAR), dtype=np.float32) / 255.0
    a = a[(313 - 224) // 2:(313 - 224) // 2 + 224]
    return (a.transpose(2, 0, 1) - MEAN) / STD

def embed(paths):
    outs = []
    for i in range(0, len(paths), args.batch):
        x = np.stack([prep(Image.open(p)) for p in paths[i:i + args.batch]]).astype(np.float32)
        f = sess.run(None, {"x": x})[0]
        outs.append(f / np.linalg.norm(f, axis=1, keepdims=True))
    return np.concatenate(outs)

files = sorted(f for f in Path(args.cache).iterdir() if re.match(r"^\d+-0\.(webp|jpg)$", f.name))
ok_files, ids = [], []
for f in files:
    try:
        Image.open(f).verify(); ok_files.append(f); ids.append(int(f.name.split("-")[0]))
    except Exception:
        pass
ids = np.array(ids, dtype=np.uint32)
cat = embed(ok_files)
log(f"catalogue : {len(ids)} cartes")

# ---------- 3. stockage des vecteurs du catalogue ----------
mean = cat.mean(0)
_, _, vt = np.linalg.svd(cat[:: max(1, len(cat) // 8000)] - mean, full_matrices=False)
P = vt[:128].T.astype(np.float32)                                   # 512 x 128
def pca(v):
    p = (v - mean) @ P
    return p / np.linalg.norm(p, axis=1, keepdims=True)
cp = pca(cat)
scale = np.abs(cp).max(0) / 127.0
cq = np.round(cp / scale).astype(np.int8)
bits = np.packbits(cat > 0, axis=1)                                  # 64 octets par carte
STORES = {
    "512 flottants": (lambda q: q @ cat.T, len(ids) * 512 * 4),
    "ACP 128, 8 bits": (lambda q: pca(q) @ (cq.astype(np.float32) * scale).T, len(ids) * 128),
    "512 bits": (lambda q: hamming(q), len(ids) * 64),
}
POP = np.array([bin(i).count("1") for i in range(256)], dtype=np.uint16)
def hamming(q):
    """−(distance de Hamming) / 512 entre les signes des requêtes et ceux du catalogue, par paquets (mémoire)."""
    qb = np.packbits(q > 0, axis=1)
    return np.concatenate([-POP[np.bitwise_xor(qb[i:i + 16, None, :], bits[None])].sum(2) / 512.0 for i in range(0, len(qb), 16)])

# fichiers pour le site : identifiants, ACP et vecteurs, les trois stockages
ids.tofile(out / "ids.u32")
mean.astype(np.float32).tofile(out / "pca-mean.f32")
P.tofile(out / "pca-128.f32")
scale.astype(np.float32).tofile(out / "pca-scale.f32")
cq.tofile(out / "catalog-pca128.i8")
bits.tofile(out / "catalog-bits512.u8")
import hashlib
version = hashlib.sha256(int8.read_bytes() + cq.tobytes() + ids.tobytes()).hexdigest()[:12]
(out / "spec.json").write_text(json.dumps({"mean": spec["mean"], "std": spec["std"], "dim": int(cat.shape[1]), "cards": int(len(ids)), "version": version, "upstream": upstream}))
log("fichiers du site écrits")
if not args.degraded:
    raise SystemExit(0)

# ---------- 4. mesure ----------
hashes = json.loads((Path(args.degraded) / "hash.json").read_text())
negs = sorted((Path(args.degraded) / "neg").glob("*.png"), key=lambda p: int(p.stem))
neg_hash = np.array([hashes["neg"][p.stem] for p in negs])
neg_q = embed(negs)

def topk(scores, k=3):
    idx = np.argsort(-scores, axis=1)[:, :k]
    return idx, np.take_along_axis(scores, idx, 1)

per = []
for sit in hashes["situations"]:
    paths = sorted((Path(args.degraded) / sit["key"]).glob("*.png"))
    want = np.array([int(p.stem) for p in paths])
    q = embed(paths)
    acc = np.array([sit["images"][p.stem]["accepted"] for p in paths])
    right = np.array([sit["images"][p.stem]["right"] for p in paths])
    per.append((sit, want, q, acc, right))
    log(sit["name"])

lines = ["# Modèle CardCorpus en second recours de l'empreinte", "",
         f"{len(ids)} cartes au catalogue, {hashes['sample']} cartes abîmées par situation, {len(negs)} images sans carte.",
         f"Modèle ONNX sur 8 bits : {size_mb:.1f} Mo. Prétraitement du navigateur (224 x 313, carré central).", ""]

# seul, selon le stockage
lines += ["## Modèle seul (carte en tête / parmi les 3)", "",
          "| image | empreinte | " + " | ".join(f"{k} ({v[1] / 1e6:.1f} Mo)" for k, v in STORES.items()) + " |",
          "|---|---:|" + "---:|" * len(STORES)]
for sit, want, q, acc, right in per:
    cells = []
    for name, (score, _) in STORES.items():
        idx, _ = topk(score(q))
        got = ids[idx]
        cells.append(f"{(got[:, 0] == want).mean() * 100:.1f} % / {(got == want[:, None]).any(1).mean() * 100:.1f} %")
    lines.append(f"| {sit['name']} | {sit['top1'] * 100:.1f} % / {sit['top3'] * 100:.1f} % | " + " | ".join(cells) + " |")
lines.append("")

# second recours, pour chaque stockage et chaque seuil
for name, (score, _) in STORES.items():
    neg_idx, neg_s = topk(score(neg_q))
    rows = []
    for t in ([0.5, 0.6, 0.7, 0.8] if name != "512 bits" else [-0.30, -0.25, -0.20, -0.15]):
        for m in [0.0, 0.03, 0.06]:
            ok = lambda s: (s[:, 0] >= t) & (s[:, 0] - s[:, 1] >= m)
            cells, tot = [], []
            for sit, want, q, acc, right in per:
                idx, s = topk(score(q))
                cc_ok = ok(s) & (ids[idx[:, 0]] == want)
                rec = (acc & right) | (~acc & cc_ok)
                cells.append(rec.mean()); tot.append(rec)
            fp = (neg_hash | ok(neg_s)).mean()
            rows.append((t, m, cells, np.concatenate(tot).mean(), fp))
    lines += [f"## Second recours, vecteurs « {name} »", "",
              "Reconnue : l'empreinte accepte la bonne carte, ou elle n'accepte rien et le modèle donne la bonne carte en tête.", "",
              "| similarité >= | écart >= | " + " | ".join(s["name"] for s in hashes["situations"]) + " | moyenne | fausses |",
              "|---:|---:|" + "---:|" * (len(hashes["situations"]) + 2)]
    base = [((p[3] & p[4]).mean()) for p in per]
    lines.append("| (empreinte seule) | | " + " | ".join(f"{b * 100:.1f} %" for b in base) + f" | {np.mean(base) * 100:.1f} % | {neg_hash.mean() * 100:.1f} % |")
    for t, m, cells, mean_, fp in rows:
        lines.append(f"| {t} | {m} | " + " | ".join(f"{c * 100:.1f} %" for c in cells) + f" | {mean_ * 100:.1f} % | {fp * 100:.1f} % |")
    lines.append("")

# Écart mesuré avec la 2e, la 3e ou la 5e : les rééditions d'une même illustration sont presque à égalité et bloquent la 2e.
# La bonne carte est comptée parmi les 3 proposées, comme pour l'empreinte (le numéro départage ensuite les rééditions).
score = STORES["ACP 128, 8 bits"][0]
_, neg_s = topk(score(neg_q), 5)
lines += ["## Second recours, rang de l'écart (ACP 128)", "",
          "| similarité >= | écart >= | avec la | " + " | ".join(s["name"] for s in hashes["situations"]) + " | moyenne | mauvaise carte | fausses (sans carte) |",
          "|---:|---:|---:|" + "---:|" * (len(hashes["situations"]) + 3)]
tops = [topk(score(p[2]), 5) for p in per]
for rank in [1, 2, 4]:
    for t in [0.75, 0.8, 0.85]:
        for m in [0.06, 0.1, 0.15, 0.2]:
            ok = lambda s: (s[:, 0] >= t) & (s[:, 0] - s[:, rank] >= m)
            cells, wrong = [], []
            for (sit, want, q, acc, right), (idx, s) in zip(per, tops):
                in3 = (ids[idx[:, :3]] == want[:, None]).any(1)
                cells.append(((acc & right) | (~acc & ok(s) & in3)).mean())
                wrong.append((~acc & ok(s) & ~in3).mean())
            lines.append(f"| {t} | {m} | {rank + 1}e | " + " | ".join(f"{c * 100:.1f} %" for c in cells)
                         + f" | {np.mean(cells) * 100:.1f} % | {np.mean(wrong) * 100:.2f} % | {(neg_hash | ok(neg_s)).mean() * 100:.1f} % |")
lines.append("")

# durée d'une image seule, processeur du serveur, 1 fil (proche d'un cœur de téléphone récent, en plus rapide)
so1 = ort.SessionOptions(); so1.intra_op_num_threads = 1
s1 = ort.InferenceSession(str(int8), so1, providers=["CPUExecutionProvider"])
x = prep(Image.new("RGB", (245, 342)))[None].astype(np.float32)
for _ in range(3): s1.run(None, {"x": x})
t = time.time()
for _ in range(10): s1.run(None, {"x": x})
lines.append(f"Une image, 8 bits, un seul fil du serveur : {(time.time() - t) / 10 * 1000:.0f} ms.")

(Path(args.out) / "cardcorpus.md").write_text("\n".join(lines))
print("\n".join(lines))
