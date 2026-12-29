"""Local SigLIP 2 text encoder. Read newline-delimited JSON on stdin."""
import argparse
import json
import os
import select
import sys
import time
from pathlib import Path
from typing import List

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

MAX_LENGTH = 64
PAD_TOKEN_ID = 0
EOS_TOKEN_ID = 1


def pick_text_onnx(model_dir: Path) -> Path:
    candidates = [
        model_dir / "onnx" / "text_model_int8.onnx",
        model_dir / "onnx" / "text_model_fp16.onnx",
        model_dir / "onnx" / "text_model.onnx",
        model_dir / "text_model_int8.onnx",
        model_dir / "text_model.onnx",
    ]
    for p in candidates:
        if p.exists():
            return p
    raise FileNotFoundError(f"No text_model*.onnx found in {model_dir}")


class Siglip2TextEncoder:
    def __init__(self, model_dir: Path):
        self.model_dir = Path(model_dir)
        tok_path = self.model_dir / "tokenizer.json"
        if not tok_path.exists():
            raise FileNotFoundError(f"Missing tokenizer.json in {self.model_dir}")
        tok = Tokenizer.from_file(str(tok_path))
        self.tokenizer = tok.compile() if hasattr(tok, "compile") else tok
        self.onnx_path = pick_text_onnx(self.model_dir)

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = min(4, os.cpu_count() or 4)
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        # Text encoder is tiny (~270MB int8) and runs in ~15ms on CPU without CoreML compile overhead.
        self.session = ort.InferenceSession(
            str(self.onnx_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        self.input_names = [i.name for i in self.session.get_inputs()]
        self.output_names = [o.name for o in self.session.get_outputs()]
        # Prefer pooler_output / text_embeds over last_hidden_state
        self.embed_output_idx = 0
        for idx, name in enumerate(self.output_names):
            if "pooler" in name or "embed" in name:
                self.embed_output_idx = idx
                break
        # Probe dimension
        probe = self.encode("test")
        self.dim = int(probe.shape[0])

    def tokenize(self, texts: List[str]) -> np.ndarray:
        batch = np.full((len(texts), MAX_LENGTH), PAD_TOKEN_ID, dtype=np.int64)
        for i, text in enumerate(texts):
            # SigLIP 2 Gemma tokenizer: lowercase; tokenizer.json already appends EOS and pads to 64
            cleaned = " ".join(str(text or "").strip().lower().split())
            enc = self.tokenizer.encode(cleaned)
            ids = list(enc.ids[:MAX_LENGTH])
            if EOS_TOKEN_ID not in ids:
                if len(ids) >= MAX_LENGTH:
                    ids[-1] = EOS_TOKEN_ID
                else:
                    ids.append(EOS_TOKEN_ID)
            batch[i, : len(ids)] = ids
        return batch

    def encode_batch(self, texts: List[str]) -> np.ndarray:
        input_ids = self.tokenize(texts)
        feeds = {"input_ids": input_ids}
        if "attention_mask" in self.input_names:
            feeds["attention_mask"] = (input_ids != PAD_TOKEN_ID).astype(np.int64)
        outputs = self.session.run(None, feeds)
        vec = np.asarray(outputs[self.embed_output_idx], dtype=np.float32)
        if vec.ndim == 3:
            vec = vec[:, -1, :]
        norms = np.linalg.norm(vec, axis=-1, keepdims=True)
        norms = np.maximum(norms, 1e-12)
        return vec / norms

    def encode(self, query: str) -> np.ndarray:
        q = " ".join(str(query or "").strip().split())
        if not q:
            return np.zeros((768,), dtype=np.float32)
        # Ensemble raw query + standard SigLIP prompt template for stronger recall
        # on both short Chinese keywords ("圣诞", "猫") and longer phrases.
        prompts = [q, f"a photo of {q}"]
        vecs = self.encode_batch(prompts)
        avg = vecs.mean(axis=0)
        norm = float(np.linalg.norm(avg))
        return avg / max(norm, 1e-12)


def run_stdio_worker(encoder: Siglip2TextEncoder, idle_timeout: float) -> None:
    sys.stdout.write(
        json.dumps(
            {
                "ready": True,
                "model": encoder.model_dir.name,
                "onnx": encoder.onnx_path.name,
                "dim": encoder.dim,
            },
            ensure_ascii=False,
        )
        + "\n"
    )
    sys.stdout.flush()

    fd = sys.stdin.fileno()
    stream = os.fdopen(fd, 'rb', buffering=0, closefd=False)
    while True:
        if idle_timeout > 0:
            rlist, _, _ = select.select([fd], [], [], idle_timeout)
            if not rlist:
                # Idle timeout reached — exit cleanly to free memory.
                return
        line = stream.readline().decode('utf-8')
        if not line:
            return
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            payload = json.loads(line)
            req_id = payload.get("id")
            if payload.get("cmd") == "quit":
                return
            query = str(payload.get("query") or "").strip()
            t0 = time.perf_counter()
            vec = encoder.encode(query)
            elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
            resp = {
                "id": req_id,
                "dim": int(vec.shape[0]),
                "embedding": [round(float(x), 6) for x in vec.tolist()],
                "elapsedMs": elapsed_ms,
            }
        except Exception as exc:
            resp = {"id": req_id, "error": str(exc)}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()



if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--idle-timeout", type=float, default=300)
    args = parser.parse_args()
    run_stdio_worker(Siglip2TextEncoder(args.model_dir), args.idle_timeout)
