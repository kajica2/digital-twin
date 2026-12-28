from __future__ import annotations
import hashlib, json, os, shutil, subprocess, sys, threading
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

MODEL_ID = "MIT/ast-finetuned-audioset-10-10-0.4593"
MODEL_REVISION = "main"
MODEL_RELEASE = "ast-audioset-v1"  # bump/change when the shipped AI model/revision changes
TARGET_SR = 16000
ANALYZER_VERSION = "2"
SUPPORTED_EXTENSIONS = {".wav", ".wave", ".aif", ".aiff", ".flac", ".mp3", ".m4a", ".mp4", ".aac", ".ogg", ".opus"}


def clean_label(label: str) -> str:
    return " ".join(label.strip().split()).replace(";", ",")


def require_ffmpeg() -> str:
    bundle_root = getattr(sys, "_MEIPASS", None)
    if bundle_root:
        for candidate in (Path(bundle_root)/"ffmpeg", Path(bundle_root)/"ffmpeg.exe", Path(bundle_root)/"bin"/"ffmpeg", Path(bundle_root)/"bin"/"ffmpeg.exe"):
            if candidate.exists(): return str(candidate)
    exe = shutil.which("ffmpeg")
    if exe: return exe
    for p in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"):
        if Path(p).exists(): return p
    raise RuntimeError("ffmpeg was not found. Install ffmpeg for source mode; release builds bundle it.")


def ffmpeg_version() -> str:
    try:
        p=subprocess.run([require_ffmpeg(), "-version"], capture_output=True, text=True, timeout=5)
        return (p.stdout.splitlines() or ["unknown"])[0]
    except Exception: return "unknown"


def decode_audio(path: Path, sample_rate: int = TARGET_SR):
    import numpy as np
    p=subprocess.run([require_ffmpeg(), "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sample_rate), "-f", "f32le", "pipe:1"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if p.returncode != 0:
        raise RuntimeError(p.stderr.decode("utf-8", errors="replace").strip() or "ffmpeg decode failed")
    return np.frombuffer(p.stdout, dtype="<f4").copy()


def scan_audio_files(root: Path) -> List[Path]:
    out=[]
    for p in root.rglob("*"):
        if p.is_file() and p.suffix.lower() in SUPPORTED_EXTENSIONS and not p.name.endswith(".before-ai-tags.bak"):
            out.append(p)
    return sorted(out)


class AudioEventModel:
    def __init__(self, device: str="auto"):
        import torch
        from transformers import AutoFeatureExtractor, ASTForAudioClassification
        self.torch=torch
        self.processor=AutoFeatureExtractor.from_pretrained(MODEL_ID, revision=MODEL_REVISION)
        self.model=ASTForAudioClassification.from_pretrained(MODEL_ID, revision=MODEL_REVISION)
        if device == "auto":
            if torch.cuda.is_available(): dev="cuda"
            elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available(): dev="mps"
            else: dev="cpu"
        else: dev=device
        self.device=torch.device(dev)
        self.model.to(self.device); self.model.eval()
        self.commit_hash = str(getattr(self.model.config, "_commit_hash", None) or MODEL_REVISION)

    @property
    def identity(self):
        return {"framework":"transformers", "architecture":"ASTForAudioClassification", "model_id":MODEL_ID, "requested_revision":MODEL_REVISION, "model_release":MODEL_RELEASE, "resolved_revision":self.commit_hash}

    def infer(self, audio, sr: int=TARGET_SR) -> List[Tuple[str,float]]:
        inputs=self.processor(audio, sampling_rate=sr, return_tensors="pt")
        inputs={k:v.to(self.device) for k,v in inputs.items()}
        with self.torch.inference_mode():
            logits=self.model(**inputs).logits[0]
            scores=self.torch.sigmoid(logits).detach().float().cpu()
        vals, inds=self.torch.sort(scores, descending=True)
        return [(clean_label(self.model.config.id2label[int(i)]), float(s)) for s,i in zip(vals.tolist(), inds.tolist())]


def analysis_parameters(window_seconds: float, hop_seconds: float) -> Dict:
    return {"window_seconds":float(window_seconds), "hop_seconds":float(hop_seconds), "target_sample_rate":TARGET_SR, "channel_mode":"mono", "aggregation":"max", "segment_padding":"zero", "analyzer_version":ANALYZER_VERSION, "ffmpeg":ffmpeg_version()}


def configured_model_identity() -> Dict:
    # This stable identity lets post-processing changes reuse stored inference without even loading the model.
    # When a future app ships a new model or pinned revision, change MODEL_RELEASE / MODEL_REVISION.
    return {"framework":"transformers", "architecture":"ASTForAudioClassification", "model_id":MODEL_ID, "requested_revision":MODEL_REVISION, "model_release":MODEL_RELEASE}

def analysis_fingerprint(model_identity: Dict, params: Dict) -> str:
    # Threshold/max-tags are deliberately excluded: they do not alter inference.
    stable_model={k:v for k,v in model_identity.items() if k != "resolved_revision"}
    obj={"model":stable_model, "analysis_parameters":params}
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",",":")).encode()).hexdigest()


def analyze_file(model: AudioEventModel, path: Path, window_seconds: float, hop_seconds: float, progress_cb=None, stop_event: Optional[threading.Event]=None) -> Dict:
    import numpy as np
    audio=decode_audio(path, TARGET_SR)
    duration=float(len(audio)/TARGET_SR)
    window=max(1,int(window_seconds*TARGET_SR)); hop=max(1,int(hop_seconds*TARGET_SR))
    if len(audio)<=window: starts=[0]
    else:
        starts=list(range(0, max(1,len(audio)-window+1), hop))
        if starts[-1]+window<len(audio): starts.append(max(0,len(audio)-window))
    aggregate: Dict[str,Dict] = {}
    segments=[]
    for idx,start in enumerate(starts):
        if stop_event and stop_event.is_set(): raise InterruptedError("Analysis stopped")
        seg=audio[start:start+window]
        if len(seg)<window: seg=np.pad(seg,(0,window-len(seg)))
        scores=model.infer(seg, TARGET_SR)
        score_obj={label:score for label,score in scores}
        segments.append({"start_sec":start/TARGET_SR, "end_sec":min(duration,(start+window)/TARGET_SR), "scores":score_obj})
        for label,score in scores:
            d=aggregate.get(label)
            if d is None or score>d["score"]:
                aggregate[label]={"score":score,"peak_time_sec":start/TARGET_SR}
        if progress_cb: progress_cb((idx+1)/len(starts))
    ordered=dict(sorted(aggregate.items(), key=lambda kv:(-kv[1]["score"],kv[0].lower())))
    return {"duration_sec":duration, "segment_count":len(segments), "aggregate_scores":ordered, "segments":segments}
