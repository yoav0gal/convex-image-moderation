# /// script
# requires-python = ">=3.10"
# dependencies = ["timm==1.0.22", "torch==2.9.1", "pillow==12.0.0"]
# ///
"""Compare the engine with the original model in full precision, on your own images.

    uv run engine/compare.py photos/*.jpg

Images longer than 1.8:1 are left out, because the engine looks at those in parts.
Faded and dark images can score higher here, because the engine also tries them with more contrast.
"""

import subprocess
import sys
from pathlib import Path

import timm
import torch
from PIL import Image, ImageOps

model = timm.create_model("hf_hub:Marqo/nsfw-image-detection-384", pretrained=True).eval()
config = timm.data.resolve_model_data_config(model) | {"crop_pct": 1.0, "crop_mode": "squash"}
transform = timm.data.create_transform(**config, is_training=False)
score = Path(__file__).parent.parent / "scripts/score.mjs"
output = subprocess.run(["node", score, *sys.argv[1:]], capture_output=True, text=True, check=True).stdout

rows = []
for line in output.splitlines():
    ours, path = line.split("\t")
    if ours[0] not in "01":
        continue
    image = ImageOps.exif_transpose(Image.open(path))
    if max(image.size) > 1.8 * min(image.size) or image.has_transparency_data:
        continue
    with torch.no_grad():
        original = model(transform(image.convert("RGB"))[None]).softmax(-1)[0, 0].item()
    rows.append((abs(original - float(ours)), original, float(ours), path))

for difference, original, ours, path in sorted(rows, reverse=True):
    print(f"{difference:.3f}  original {original:.3f}  engine {ours:.3f}  {path}")
print(f"{len(rows)} images, mean {sum(row[0] for row in rows) / len(rows):.4f}, max {max(rows)[0]:.4f}")
