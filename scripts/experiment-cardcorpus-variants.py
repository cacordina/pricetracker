#!/usr/bin/env python3
"""D'où vient la perte de précision du modèle CardCorpus préparé pour le navigateur ? Modèle seul (carte en tête), sur les
cartes abîmées de dump-degraded.mjs, pour : poids sur 32 bits ou 8 bits (par tenseur, par canal), prétraitement du
navigateur (224 x 313 direct, carré central) ou celui de CardCorpus (384 x 536 bicubique, côté court à 224, carré central).

    python scripts/experiment-cardcorpus-variants.py --cache .images --degraded out/degraded --out out
Écrit out/cardcorpus-variants.md et, pour la meilleure variante 8 bits, out/cardcorpus-best/matcher-int8.onnx.
"""
import argparse, re, shutil, time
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
ap.add_argument("--degraded", default="out/degraded")
ap.add_argument("--out", default="out")
ap.add_argument("--catalog", type=int, default=6000, help="cartes du catalogue (les cartes abîmées en font partie)")
args = ap.parse_args()
t0 = time.time()
log = lambda m: print(f"{m} ({time.time() - t0:.0f} s)", flush=True)

W = Path(snapshot_download(HUB_REPO, allow_patterns=["pipeline.json", "models/matcher.safetensors"]))
cfg = load_config(W); spec = cfg["embedder"]
work = Path(args.out) / "variants"; work.mkdir(parents=True, exist_ok=True)
matcher = tower.load(W / "models" / "matcher.safetensors", spec, "cpu").eval()
to_onnx(matcher, "matcher", torch.zeros(4, 3, 224, 224), {0: "batch"}, folder=work)
fp32 = next(work.glob("matcher-*.onnx"))
models = {"32 bits": fp32}
quantize_dynamic(str(fp32), str(work / "int8.onnx"), weight_type=QuantType.QInt8); models["8 bits par tenseur"] = work / "int8.onnx"
quantize_dynamic(str(fp32), str(work / "int8-pc.onnx"), weight_type=QuantType.QInt8, per_channel=True); models["8 bits par canal"] = work / "int8-pc.onnx"
quantize_dynamic(str(fp32), str(work / "int8-mm.onnx"), weight_type=QuantType.QInt8, per_channel=True, op_types_to_quantize=["MatMul"]); models["8 bits par canal, MatMul seuls"] = work / "int8-mm.onnx"
sizes = {k: v.stat().st_size / 1e6 for k, v in models.items()}
log("modèles prêts : " + ", ".join(f"{k} {s:.1f} Mo" for k, s in sizes.items()))

MEAN = np.array(spec["mean"], dtype=np.float32)[:, None, None]; STD = np.array(spec["std"], dtype=np.float32)[:, None, None]
def norm(a): return (a.transpose(2, 0, 1) - MEAN) / STD
def prep_nav(im):
    a = np.asarray(im.convert("RGB").resize((224, 313), Image.BILINEAR), dtype=np.float32) / 255.0
    return norm(a[44:268])
tv = tower.preprocess(spec)
def prep_cc(im): return tv(im.convert("RGB").resize((384, 536), Image.BICUBIC)).numpy()
def prep_nav_bicubic(im):
    a = np.asarray(im.convert("RGB").resize((224, 313), Image.BICUBIC), dtype=np.float32) / 255.0
    return norm(a[44:268])
PREPS = {"navigateur (bilinéaire)": prep_nav, "navigateur (bicubique)": prep_nav_bicubic, "CardCorpus": prep_cc}

deg = Path(args.degraded)
sits = [d for d in sorted(deg.iterdir()) if d.is_dir() and d.name != "neg"]
queries = {d.name: sorted(d.glob("*.png")) for d in sits}
want_ids = sorted({int(p.stem) for ps in queries.values() for p in ps})
files = {int(f.name.split("-")[0]): f for f in Path(args.cache).iterdir() if re.match(r"^\d+-0\.(webp|jpg)$", f.name)}
others = [i for i in sorted(files) if i not in set(want_ids)]
rng = np.random.default_rng(1)
cat_ids = np.array(want_ids + list(rng.choice(others, max(0, args.catalog - len(want_ids)), replace=False)))

def embed(sess, prep, paths, batch=32):
    out = []
    for i in range(0, len(paths), batch):
        x = np.stack([prep(Image.open(p)) for p in paths[i:i + batch]]).astype(np.float32)
        f = sess.run(None, {"x": x})[0]; out.append(f / np.linalg.norm(f, axis=1, keepdims=True))
    return np.concatenate(out)

rows = []
for mname, path in models.items():
    sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    for pname, prep in PREPS.items():
        if mname != "32 bits" and pname == "navigateur (bicubique)": continue
        cat = embed(sess, prep, [files[i] for i in cat_ids])
        res = {}
        for sname, ps in queries.items():
            q = embed(sess, prep, ps)
            got = cat_ids[np.argmax(q @ cat.T, axis=1)]
            res[sname] = (got == np.array([int(p.stem) for p in ps])).mean()
        rows.append((mname, pname, res)); log(f"{mname}, {pname}")

names = list(queries)
md = ["# Modèle CardCorpus : précision selon la compression et le prétraitement", "",
      f"Modèle seul, carte en tête, parmi {len(cat_ids)} cartes du catalogue (moins que les 18 313 : chiffres plus hauts, à comparer entre eux).", "",
      "| poids | prétraitement | " + " | ".join(names) + " | moyenne |", "|---|---|" + "---:|" * (len(names) + 1),
      *[f"| {m} ({sizes[m]:.1f} Mo) | {p} | " + " | ".join(f"{r[n] * 100:.1f} %" for n in names) + f" | {np.mean(list(r.values())) * 100:.1f} % |" for m, p, r in rows], ""]
(Path(args.out) / "cardcorpus-variants.md").write_text("\n".join(md)); print("\n".join(md))
best = max((r for r in rows if r[0] != "32 bits"), key=lambda r: np.mean(list(r[2].values())))
(Path(args.out) / "cardcorpus-best").mkdir(exist_ok=True)
shutil.copy(models[best[0]], Path(args.out) / "cardcorpus-best" / "matcher-int8.onnx")
shutil.rmtree(work)
