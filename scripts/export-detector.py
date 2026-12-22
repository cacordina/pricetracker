#!/usr/bin/env python3
"""Détecteur de cartes de CardCorpus (QuadDet, 1,4 M de paramètres, Apache 2.0 :
https://huggingface.co/cardcorpus/pokemon-card-scanner) exporté pour le navigateur : les quatre coins de chaque carte d'une
image, lus par site/lib/detect.js.

    pip install torch "cardcorpus-scanner @ git+https://github.com/cardcorpus/pokemon-card-scanner" onnxruntime onnx
    python scripts/export-detector.py --out out/cardcorpus [--log]

Entrée « x » : (1, 3, H, L), RVB de 0 à 1, côtés multiples de 32. Sortie « out » : (1, 15, H/4, L/4), voir export_tensor de
cardcorpus_scanner.detector. --log : écrit aussi le fichier dans le journal (lignes DETECTEUR, base64).
"""
import argparse, base64
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from huggingface_hub import snapshot_download
from cardcorpus_scanner import detector
from cardcorpus_scanner.scanner import load_config, HUB_REPO

ap = argparse.ArgumentParser()
ap.add_argument("--out", default="out/cardcorpus")
ap.add_argument("--log", action="store_true")
args = ap.parse_args()

W = Path(snapshot_download(HUB_REPO, allow_patterns=["pipeline.json", "models/detector.safetensors"]))
model = detector.Detector(W / "models" / "detector.safetensors", load_config(W)["detector"]["model"], 0.2).model


class Export(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.model = model

    def forward(self, x):
        return detector.export_tensor(*self.model(x))


net = Export().eval()
path = Path(args.out) / "detector.onnx"
path.parent.mkdir(parents=True, exist_ok=True)
with torch.no_grad():
    torch.onnx.export(net, (torch.rand(1, 3, 640, 448),), str(path), input_names=["x"], output_names=["out"], opset_version=17,
                      dynamic_axes={"x": {2: "h", 3: "w"}, "out": {2: "h4", 3: "w4"}}, dynamo=False)
    # même résultat que PyTorch, à une autre taille que celle de l'export
    x = torch.rand(1, 3, 512, 640)
    want = net(x).numpy()
got = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"]).run(None, {"x": x.numpy()})[0]
if got.shape != want.shape or np.abs(got - want).max() > 1e-2:
    raise SystemExit(f"l'export ne donne pas le même résultat que PyTorch ({np.abs(got - want).max():.4f})")
print(f"{path} : {path.stat().st_size / 1e6:.1f} Mo, révision {W.name}, écart {np.abs(got - want).max():.5f}")
if args.log:
    b = base64.b64encode(path.read_bytes()).decode()
    for i in range(0, len(b), 30000):
        print("DETECTEUR", i // 30000, b[i:i + 30000])
