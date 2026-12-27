# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy==2.3.5", "safetensors==0.7.0"]
# ///
"""Quantize Marqo/nsfw-image-detection-384 to the flat file the engine embeds.

Every matrix has one scale per output row and is stored as `round(w / scale) + 64`,
so weights sit in 0..=127, the range relaxed SIMD needs to give one answer on every CPU.
Biases, norms and embeddings stay float32. The order here is the order `model.rs` reads.

    uv run engine/export_weights.py
"""

import hashlib
from pathlib import Path
from urllib.request import urlopen

import numpy as np
from safetensors.numpy import load

REVISION = "0c26ec22111b83f106d72a55f611ec35962bcb65"
SHA256 = "6bf2e0f64a1d20169736c2836e3a787b12379fdc08ba87f7d94a7a3d58eeefce"
MODEL = f"https://huggingface.co/Marqo/nsfw-image-detection-384/resolve/{REVISION}/model.safetensors"

with urlopen(MODEL) as response:
    source = response.read()
assert hashlib.sha256(source).hexdigest() == SHA256, "the downloaded model is not the pinned one"
tensors = load(source)
out = bytearray()


def floats(array):
    out.extend(np.ascontiguousarray(array, dtype="<f4").tobytes())


def linear(name, weight=None, offset=0.0):
    weight = tensors.pop(f"{name}.weight") if weight is None else weight
    scale = np.abs(weight).max(axis=1) / 63.0
    scale[scale == 0] = 1.0
    floats(scale)
    floats(tensors.pop(f"{name}.bias") + offset * weight.sum(axis=1))
    out.extend((np.rint(weight / scale[:, None]) + 64).astype(np.uint8).tobytes())


def norm(name):
    floats(tensors.pop(f"{name}.weight"))
    floats(tensors.pop(f"{name}.bias"))


# The engine feeds patches as interleaved RGB rows, so reorder (out, c, y, x) to (out, y, x, c).
patch = tensors.pop("patch_embed.proj.weight").transpose(0, 2, 3, 1)
# It also feeds pixels as `p - 128`; the model expects `(p - 127.5) / 127.5`, so the bias absorbs the half.
linear("patch_embed.proj", patch.reshape(patch.shape[0], -1), offset=0.5 / 127.5)
floats(tensors.pop("cls_token"))
floats(tensors.pop("pos_embed"))
for i in range(12):
    norm(f"blocks.{i}.norm1")
    linear(f"blocks.{i}.attn.qkv")
    linear(f"blocks.{i}.attn.proj")
    norm(f"blocks.{i}.norm2")
    linear(f"blocks.{i}.mlp.fc1")
    linear(f"blocks.{i}.mlp.fc2")
norm("norm")
linear("head")
assert not tensors, f"unused tensors: {list(tensors)}"
target = Path(__file__).with_name("weights.bin")
target.write_bytes(out)
print(f"{target.name}: {len(out):,} bytes")
