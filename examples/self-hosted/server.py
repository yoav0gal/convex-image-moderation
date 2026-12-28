# /// script
# requires-python = ">=3.10"
# dependencies = ["transformers==4.57.6", "timm==1.0.22", "torch==2.9.1", "torchvision==0.24.1", "pillow==12.0.0"]
# ///
"""Scores photos with an open Hugging Face model, on a machine you control.

    TOKEN=... uv run server.py

It takes a photo as the body of a POST and answers with a score for each label. The
model is downloaded once. Photos stay in memory and are never written or sent on.
"""

import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from threading import Lock

from PIL import Image, ImageOps
from transformers import pipeline

TOKEN = os.environ["TOKEN"]
MODEL = os.environ.get("MODEL", "Freepik/nsfw_image_detector")
REVISION = os.environ.get("REVISION", "15b85477e4fd2000db76ae9aae0f89a72f95e2e3")
MAX_BYTES = 10_000_000
Image.MAX_IMAGE_PIXELS = 25_000_000  # Pillow refuses twice this.

classify = pipeline("image-classification", model=MODEL, revision=REVISION)
one_at_a_time = Lock()


def score(body):
    image = Image.open(BytesIO(body), formats=["JPEG", "PNG", "WEBP"])
    if getattr(image, "n_frames", 1) > 1:
        raise ValueError("animated")
    image = ImageOps.exif_transpose(image).convert("RGBA")
    # A see-through picture can hide on one background, so look at both.
    backgrounds = ["white", "black"] if image.getextrema()[3][0] < 255 else ["white"]
    scores = {}
    for background in backgrounds:
        page = Image.new("RGBA", image.size, background)
        page.alpha_composite(image)
        with one_at_a_time:
            results = classify(page.convert("RGB"), top_k=None)
        for result in results:
            scores[result["label"]] = max(scores.get(result["label"], 0), result["score"])
    return scores


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if not hmac.compare_digest(self.headers.get("Authorization", ""), f"Bearer {TOKEN}"):
            return self.answer(401)
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= MAX_BYTES:
            return self.answer(413)
        body = self.rfile.read(length)
        try:
            scores = score(body)
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            return self.answer(415)
        self.answer(200, scores)

    def answer(self, status, body=None):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


port = int(os.environ.get("PORT", 8000))
print(f"Scoring photos with {MODEL} on port {port}", flush=True)
ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
