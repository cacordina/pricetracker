#!/usr/bin/env python3
import inspect, json
from pathlib import Path
from huggingface_hub import snapshot_download
from cardcorpus_scanner import detector, runtime
from cardcorpus_scanner.scanner import load_config, HUB_REPO
W = Path(snapshot_download(HUB_REPO, allow_patterns=["pipeline.json", "models/detector.safetensors"]))
print(W.name, json.dumps(load_config(W)["detector"]))
print(inspect.getsource(detector)); print(inspect.getsource(runtime.to_onnx))
