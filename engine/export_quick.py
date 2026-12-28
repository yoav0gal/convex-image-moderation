# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy==2.3.5", "safetensors==0.7.0"]
# ///
"""Quantize OwenElliott/image-safety-classifier-s to the flat file the engine embeds.

Weights are stored as in `export_weights.py`, with rows padded to sixteen. Batch norms and
layer scales are folded into the layers next to them, so the engine never sees them.
The order here is the order `swiftformer.rs` reads.

    uv run engine/export_quick.py
"""

import hashlib
from pathlib import Path
from urllib.request import urlopen

import numpy as np
from safetensors.numpy import load

REVISION = "68667681a0a99593d9d1abcc70d83b6a400e6406"
SHA256 = "5a7a68c1036cd8b117662a910718f6a2d6a56d18996e70b19d5f79b1b7c892a2"
MODEL = f"https://huggingface.co/OwenElliott/image-safety-classifier-s/resolve/{REVISION}/model.safetensors"
MEAN = np.array([0.485, 0.456, 0.406])
STD = np.array([0.229, 0.224, 0.225])
BLOCKS = [3, 3, 9, 6]

with urlopen(MODEL) as response:
    source = response.read()
assert hashlib.sha256(source).hexdigest() == SHA256, "the downloaded model is not the pinned one"
tensors = {k: v.astype(np.float64) for k, v in load(source).items() if not k.endswith("num_batches_tracked")}
out = bytearray()


def layer(name):
    weight, bias = tensors.pop(f"{name}.weight"), tensors.pop(f"{name}.bias")
    return weight.reshape(weight.shape[0], *([-1] if weight.shape[2:] in [(), (1, 1)] else weight.shape[1:])), bias


def norm(name):
    """A batch norm as `x * scale + shift`."""
    scale = tensors.pop(f"{name}.weight") / np.sqrt(tensors.pop(f"{name}.running_var") + 1e-5)
    return scale, tensors.pop(f"{name}.bias") - tensors.pop(f"{name}.running_mean") * scale


def after(weight, bias, scale, shift=0.0):
    return weight * scale.reshape(-1, *[1] * (weight.ndim - 1)), bias * scale + shift


def before(weight, bias, scale, shift):
    return weight * scale, bias + weight @ shift


def floats(array):
    out.extend(np.ascontiguousarray(array, dtype="<f4").tobytes())


def linear(weight, bias):
    if weight.ndim == 4:
        # The engine feeds patches as interleaved rows: (out, c, y, x) to (out, y, x, c).
        weight = weight.transpose(0, 2, 3, 1).reshape(weight.shape[0], -1)
    scale = np.abs(weight).max(axis=1) / 63.0
    scale[scale == 0] = 1.0
    floats(scale)
    floats(bias)
    whole = np.rint(weight / scale[:, None])
    padded = np.pad(whole, ((0, 0), (0, -weight.shape[1] % 16)))
    out.extend((padded + 64).astype(np.uint8).tobytes())


def scale_of(name):
    return tensors.pop(f"{name}.gamma").reshape(-1)


def near(name):
    """The 3 x 3 convolution of each channel, then two layers."""
    weight, bias = after(*layer(f"{name}.dwconv"), *norm(f"{name}.norm"))
    floats(weight[:, 0].reshape(-1, 9).T)
    floats(bias)
    linear(*layer(f"{name}.pwconv1"))
    linear(*after(*layer(f"{name}.pwconv2"), scale_of(f"{name}.layer_scale")))


# The engine feeds pixels as `p - 128`; the model expects `(p / 255 - mean) / std`.
weight, bias = after(*layer("stem.0"), *norm("stem.1"))
bias = bias + (weight.sum(axis=(2, 3)) * ((128 / 255 - MEAN) / STD)).sum(axis=1)
linear(weight / (255 * STD)[None, :, None, None], bias)
linear(*after(*layer("stem.3"), *norm("stem.4")))
for stage, blocks in enumerate(BLOCKS):
    if stage:
        linear(*after(*layer(f"stages.{stage}.downsample.proj"), *norm(f"stages.{stage}.downsample.norm")))
    for block in range(blocks - 1):
        near(f"stages.{stage}.blocks.{block}")
    name = f"stages.{stage}.blocks.{blocks - 1}"
    near(f"{name}.local_representation")
    linear(*layer(f"{name}.attn.to_query"))
    linear(*layer(f"{name}.attn.to_key"))
    floats(tensors.pop(f"{name}.attn.w_g"))
    linear(*layer(f"{name}.attn.proj"))
    linear(*after(*layer(f"{name}.attn.final"), scale_of(f"{name}.layer_scale_1")))
    linear(*before(*layer(f"{name}.linear.fc1"), *norm(f"{name}.linear.norm1")))
    linear(*after(*layer(f"{name}.linear.fc2"), scale_of(f"{name}.layer_scale_2")))
# The model averages two heads.
heads = zip(layer("head"), layer("head_dist"))
linear(*before(*(sum(pair) / 2 for pair in heads), *norm("norm")))
assert not tensors, f"unused tensors: {list(tensors)}"
target = Path(__file__).with_name("quick.bin")
target.write_bytes(out)
print(f"{target.name}: {len(out):,} bytes")
