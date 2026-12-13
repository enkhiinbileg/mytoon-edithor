"""Local Offline Mongolian Voice Studio (FastAPI + single-page HTML UI).

Supports both short lines and 1-2+ hour video scripts with:
- Automatic sentence/paragraph chunking (optimal 5-12s clips)
- Background job queue with live % progress, elapsed time, and ETA
- Pause / Resume support and per-sentence edit + regenerate
- Streaming 24 kHz WAV + MP3 merge for CapCut / Premiere
Runs at http://127.0.0.1:7860 (100% offline).
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import ctypes
import gc
import json
import os
import re
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import uvicorn
from fastapi import FastAPI, HTTPException, Header
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent
VOICES_DIR = ROOT / "voices"
EXP_DIRS = [
    ("v2 (шинэ)", ROOT / "exp" / "lora_myvoice_v2_r32"),
    ("v1", ROOT / "exp" / "lora_myvoice_r16"),
]
BEST_JSON = ROOT / "exp" / "best_checkpoint.json"
REFS_JSON = ROOT / "data" / "manifests" / "ref_candidates.json"
GEN_DIR = ROOT / "studio_outputs"
JOBS_DIR = GEN_DIR / "jobs"
GEN_DIR.mkdir(parents=True, exist_ok=True)
JOBS_DIR.mkdir(parents=True, exist_ok=True)

os.environ.setdefault("HF_HUB_OFFLINE", "1")

app = FastAPI(title="Миний Хоолой — Local Voice Studio")
eval_candidates = [ROOT / "out_v2", ROOT / "out"]
if VOICES_DIR.exists():
    eval_candidates.extend(sorted(VOICES_DIR.glob("*/eval")))
eval_dir = next((d for d in eval_candidates if d.exists()), None)
if eval_dir is not None:
    app.mount("/eval", StaticFiles(directory=str(eval_dir), html=True), name="eval")

# Reuse the same CUDA context/workspaces across API requests and jobs.
GPU_WORKER = ThreadPoolExecutor(max_workers=1, thread_name_prefix="studio-gpu")


def release_gpu_cache():
    gc.collect()
    torch.cuda.empty_cache()


def gpu_stats():
    mib = 1024 ** 2
    return {"allocated_mb": round(torch.cuda.memory_allocated() / mib),
            "reserved_mb": round(torch.cuda.memory_reserved() / mib)}

JOBS_LOCK = threading.Lock()

STATE = {
    "model": None,
    "loaded_ckpt": None,
    "ref_prompt": None,
    "ref_clip": None,
}
JOBS: dict[str, dict] = {}


def set_keep_awake(active: bool) -> None:
    es_continuous = 0x80000000
    es_system_required = 0x00000001
    flags = (es_continuous | es_system_required) if active else es_continuous
    ctypes.windll.kernel32.SetThreadExecutionState(flags)


def list_voices() -> list[dict]:
    voices = []
    if VOICES_DIR.exists():
        for vj in sorted(VOICES_DIR.glob("*/voice.json")):
            try:
                meta = json.loads(vj.read_text(encoding="utf-8"))
                vdir = vj.parent
                ckpts = []
                for c in meta.get("checkpoints", []):
                    p = vdir / c["rel_path"]
                    if p.exists():
                        ckpts.append({"id": c["label"], "path": str(p), "is_best": bool(c.get("is_best"))})
                if ckpts:
                    voices.append(
                        {
                            "slug": meta["slug"],
                            "name": meta["name"],
                            "checkpoints": ckpts,
                            "default_path": ckpts[0]["path"],
                        }
                    )
            except Exception:
                pass

    exp_ckpts = []
    if (ROOT / "exp").exists():
        for exp_dir in sorted((ROOT / "exp").iterdir(), reverse=True):
            if not exp_dir.is_dir():
                continue
            for p in sorted(exp_dir.glob("checkpoint-*"), key=lambda x: int(x.name.split("-")[-1]), reverse=True):
                exp_ckpts.append({"id": f"{exp_dir.name} · {p.name}", "path": str(p), "is_best": False})
    if exp_ckpts:
        voices.append(
            {
                "slug": "_current_exp",
                "name": "Шинэ сургасан хоолой (хадгалаагүй)",
                "checkpoints": exp_ckpts,
                "default_path": exp_ckpts[0]["path"],
            }
        )
    return voices


def list_checkpoints() -> list[dict]:
    ckpts = []
    for v in list_voices():
        for c in v["checkpoints"]:
            ckpts.append({"id": f"[{v['name']}] {c['id']}", "path": c["path"], "voice": v["slug"]})
    ckpts.append({"id": "Base OmniVoice (LoRA-гүй)", "path": "", "voice": "base"})
    return ckpts


def default_checkpoint_path() -> str:
    if BEST_JSON.exists():
        info = json.loads(BEST_JSON.read_text(encoding="utf-8"))
        ckpt = info.get("best_pure_lora", {}).get("checkpoint")
        if ckpt and Path(ckpt).exists():
            return ckpt
    ckpts = [c for c in list_checkpoints() if c["path"]]
    return ckpts[0]["path"] if ckpts else ""


def resolve_ref_for_checkpoint(ckpt_path: str) -> tuple[str | None, str | None]:
    if ckpt_path:
        p = Path(ckpt_path).resolve()
        for parent in p.parents:
            vj = parent / "voice.json"
            if vj.exists():
                meta = json.loads(vj.read_text(encoding="utf-8"))
                ref_name = meta.get("ref_wav")
                if ref_name and (parent / ref_name).exists():
                    return str(parent / ref_name), meta.get("ref_text", "")
    if REFS_JSON.exists():
        refs = json.loads(REFS_JSON.read_text(encoding="utf-8"))
        if refs and Path(refs[0]["wav_path"]).exists():
            return refs[0]["wav_path"], refs[0].get("text", "")
    return None, None


def unload_studio_model() -> None:
    if STATE["model"] is not None:
        old = STATE["model"]
        STATE.update(model=None, loaded_ckpt=None, ref_prompt=None, ref_clip=None)
        # Drop device storage even when hooks still reference the old adapter.
        old.to_empty(device="meta")
        del old
        release_gpu_cache()


def load_studio_model(ckpt_path: str) -> None:
    if STATE["model"] is not None and STATE["loaded_ckpt"] == ckpt_path:
        return
    unload_studio_model()
    from omnivoice.models.omnivoice import OmniVoice

    print(f"[Voice Studio] Loading OmniVoice + LoRA ({ckpt_path or 'base only'})...", flush=True)
    model = OmniVoice.from_pretrained(
        "k2-fsa/OmniVoice",
        device_map="cuda:0",
        dtype=torch.float16,
        load_asr=False,
        use_kernels=False,
    )
    if ckpt_path:
        from omnivoice.utils.lora import load_lora_adapter
        model = load_lora_adapter(model, ckpt_path)

    ref_clip = None
    ref_prompt = None
    ref_wav_path, ref_text = resolve_ref_for_checkpoint(ckpt_path)
    if ref_wav_path:
        ref_clip = {"wav_path": ref_wav_path, "text": ref_text or ""}
        # Only encode reference audio for requests that actually use it.

    release_gpu_cache()
    STATE["model"] = model
    STATE["loaded_ckpt"] = ckpt_path
    STATE["ref_clip"] = ref_clip
    STATE["ref_prompt"] = ref_prompt
    print("[Voice Studio] Model ready!", flush=True)


if __package__:
    from .mn_phrases import grouped_words
else:
    from mn_phrases import grouped_words


def split_script_to_chunks(text: str, max_chars: int = 210) -> list[dict]:
    """Split long Mongolian script into natural 5-12s chunks preserving paragraph breaks."""
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = cleaned.replace("“", '"').replace("”", '"').replace("—", ", ")
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n+", cleaned) if p.strip()]
    if not paragraphs:
        paragraphs = [line.strip() for line in cleaned.splitlines() if line.strip()]

    chunks: list[dict] = []
    for p_idx, para in enumerate(paragraphs):
        lines = [ln.strip() for ln in para.splitlines() if ln.strip()]
        para_sentences: list[str] = []
        for ln in lines:
            parts = re.split(r"(?<=[.!?…])\s+", ln)
            para_sentences.extend(p.strip() for p in parts if p.strip())

        # Sub-split very long sentences at commas/semicolons or spaces, and merge tiny fragments
        pieces: list[str] = []
        for sent in para_sentences:
            if len(sent) <= max_chars:
                pieces.append(sent)
            else:
                clauses = re.split(r"(?<=[,;:])\s+", sent)
                buf = ""
                for cl in clauses:
                    if len(buf) + len(cl) + 1 <= max_chars:
                        buf = f"{buf} {cl}".strip() if buf else cl
                    else:
                        if buf:
                            pieces.append(buf)
                        if len(cl) <= max_chars:
                            buf = cl
                        else:
                            words = grouped_words(cl)
                            wbuf = ""
                            for w in words:
                                if len(wbuf) + len(w) + 1 <= max_chars:
                                    wbuf = f"{wbuf} {w}".strip() if wbuf else w
                                else:
                                    if wbuf:
                                        pieces.append(wbuf)
                                    wbuf = w
                            buf = wbuf
                if buf:
                    pieces.append(buf)

        merged: list[str] = []
        for pc in pieces:
            if merged and len(merged[-1]) < 45 and len(merged[-1]) + len(pc) + 1 <= max_chars:
                merged[-1] = f"{merged[-1]} {pc}"
            else:
                merged.append(pc)

        for m_idx, chunk_text in enumerate(merged):
            is_para_end = (m_idx == len(merged) - 1) and (p_idx < len(paragraphs) - 1)
            chunks.append(
                {
                    "idx": len(chunks),
                    "text": chunk_text,
                    "pause_after_s": 0.45 if is_para_end else 0.18,
                    "status": "pending",
                    "audio_s": 0.0,
                    "gen_s": 0.0,
                    "wav_file": f"chunk_{len(chunks):04d}.wav",
                    "error": None,
                }
            )
    return chunks


def estimate_stats(text: str, num_step: int, speed: float, max_chars: int = 210) -> dict:
    chunks = split_script_to_chunks(text, max_chars=max_chars)
    chars = sum(len(c["text"]) for c in chunks)
    # Observed rate on RTX 4060 Ti: ~14 chars/sec spoken, ~0.48s gen per 1s audio at 32 steps
    est_audio_s = chars / (13.5 * max(speed, 0.5))
    step_factor = num_step / 32.0
    est_gen_s = est_audio_s * 0.48 * step_factor
    return {
        "char_count": chars,
        "chunk_count": len(chunks),
        "est_audio_min": round(est_audio_s / 60.0, 1),
        "est_gen_min": round(est_gen_s / 60.0, 1),
    }


def save_job_meta(job: dict) -> None:
    job_dir = JOBS_DIR / job["job_id"]
    job_dir.mkdir(parents=True, exist_ok=True)
    meta_path = job_dir / "job.json"
    meta_path.write_text(json.dumps(job, ensure_ascii=False, indent=2), encoding="utf-8")


def synth_one(text, ckpt_path, use_ref_prompt, speed, num_step, seed, out_path):
    if __package__:
        from .pronunciation import render
    else:
        from pronunciation import render
    return render(_plain_synth, resolve_ref_for_checkpoint, text, ckpt_path,
                  use_ref_prompt, speed, num_step, seed, out_path)


def _plain_synth(
    text: str,
    ckpt_path: str,
    use_ref_prompt: bool,
    speed: float,
    num_step: int,
    seed: int,
    out_path: Path,
) -> tuple[float, float, int]:
    return GPU_WORKER.submit(
        _synth_on_gpu, text, ckpt_path, use_ref_prompt, speed, num_step, seed, out_path
    ).result()


def _synth_on_gpu(text, ckpt_path, use_ref_prompt, speed, num_step, seed, out_path):
    load_studio_model(ckpt_path)
    model = STATE["model"]
    actual_seed = seed if seed >= 0 else int(time.time() * 1000) % 100000
    torch.manual_seed(actual_seed)
    if use_ref_prompt and STATE["ref_prompt"] is None and STATE["ref_clip"]:
        ref = STATE["ref_clip"]
        STATE["ref_prompt"] = model.create_voice_clone_prompt(
            ref_audio=ref["wav_path"], ref_text=ref["text"])
    prompt = STATE["ref_prompt"] if (use_ref_prompt and STATE["ref_prompt"] is not None) else None
    t0 = time.perf_counter()
    with torch.inference_mode():
        audio = model.generate(
            text=text,
            language="mn",
            voice_clone_prompt=prompt,
            speed=float(speed),
            num_step=int(num_step),
        )[0]
    gen_s = time.perf_counter() - t0
    audio_s = len(audio) / model.sampling_rate
    sf.write(out_path, audio, model.sampling_rate, subtype="PCM_16")
    return audio_s, gen_s, actual_seed


def run_job_worker(job_id: str) -> None:
    set_keep_awake(True)
    try:
        with JOBS_LOCK:
            job = JOBS[job_id]
            job["status"] = "running"
            job["started_at"] = time.time()
            job["stop_requested"] = False
            save_job_meta(job)

        job_dir = JOBS_DIR / job_id
        for i in range(len(job["chunks"])):
            with JOBS_LOCK:
                if job.get("stop_requested"):
                    job["status"] = "stopped"
                    save_job_meta(job)
                    return
                chunk = job["chunks"][i]
                if chunk["status"] == "done" and (job_dir / chunk["wav_file"]).exists():
                    continue
                chunk["status"] = "running"
                ckpt = job["checkpoint"]
                use_ref = job["use_ref_prompt"]
                speed = job["speed"]
                num_step = job["num_step"]
                base_seed = job["seed"]

            seed_for_chunk = (base_seed + i) if base_seed >= 0 else -1
            out_wav = job_dir / chunk["wav_file"]
            try:
                audio_s, gen_s, used_seed = synth_one(
                    chunk["text"], ckpt, use_ref, speed, num_step, seed_for_chunk, out_wav
                )
                with JOBS_LOCK:
                    chunk["status"] = "done"
                    chunk["audio_s"] = round(audio_s, 2)
                    chunk["gen_s"] = round(gen_s, 2)
                    chunk["seed"] = used_seed
                    chunk["error"] = None
                    job["merged_wav"] = None
                    job["merged_mp3"] = None
                    save_job_meta(job)
            except Exception as exc:
                with JOBS_LOCK:
                    chunk["status"] = "error"
                    chunk["error"] = str(exc)
                    save_job_meta(job)

            if (i + 1) % 20 == 0:
                GPU_WORKER.submit(release_gpu_cache).result()

        with JOBS_LOCK:
            any_err = any(c["status"] == "error" for c in job["chunks"])
            job["status"] = "done_with_errors" if any_err else "done"
            job["finished_at"] = time.time()
            save_job_meta(job)
    finally:
        set_keep_awake(False)
        GPU_WORKER.submit(release_gpu_cache).result()


def build_job_view(job: dict) -> dict:
    chunks = job["chunks"]
    total = len(chunks)
    done_list = [c for c in chunks if c["status"] == "done"]
    done_cnt = len(done_list)
    total_chars = sum(len(c["text"]) for c in chunks)
    done_chars = sum(len(c["text"]) for c in done_list)
    pct = round((done_chars / max(total_chars, 1)) * 100.0, 1) if total else 0.0
    total_audio_s = round(sum(c.get("audio_s", 0.0) for c in done_list), 2)
    total_gen_s = sum(c.get("gen_s", 0.0) for c in done_list)

    elapsed_s = 0.0
    if job.get("started_at"):
        end_t = job.get("finished_at") if job["status"] in ("done", "done_with_errors", "stopped") else time.time()
        elapsed_s = max(0.0, (end_t or time.time()) - job["started_at"])

    eta_s = None
    if job["status"] == "running" and done_chars > 0 and done_cnt < total:
        rem_chars = max(0, total_chars - done_chars)
        sec_per_char = total_gen_s / max(done_chars, 1)
        eta_s = round(rem_chars * sec_per_char, 1)

    jid = job["job_id"]
    return {
        "job_id": jid,
        "title": job.get("title", ""),
        "status": job["status"],
        "percent": pct,
        "done_chunks": done_cnt,
        "total_chunks": total,
        "elapsed_s": round(elapsed_s, 1),
        "eta_s": eta_s,
        "total_audio_s": total_audio_s,
        "merged_wav_url": f"/jobs/{jid}/files/{job['merged_wav']}" if job.get("merged_wav") else None,
        "merged_mp3_url": f"/jobs/{jid}/files/{job['merged_mp3']}" if job.get("merged_mp3") else None,
        "chunks": [
            {
                "idx": c["idx"],
                "text": c["text"],
                "status": c["status"],
                "audio_s": c.get("audio_s", 0.0),
                "gen_s": c.get("gen_s", 0.0),
                "error": c.get("error"),
                "url": f"/jobs/{jid}/files/{c['wav_file']}" if c["status"] == "done" else None,
            }
            for c in chunks
        ],
    }


def load_saved_jobs() -> None:
    for job_json in sorted(JOBS_DIR.glob("*/job.json"), reverse=True)[:15]:
        try:
            job = json.loads(job_json.read_text(encoding="utf-8"))
            if job.get("status") == "running":
                job["status"] = "stopped"
                for c in job.get("chunks", []):
                    if c.get("status") == "running":
                        c["status"] = "pending"
            JOBS[job["job_id"]] = job
        except Exception:
            pass


class SpeakRequest(BaseModel):
    preview_plain: bool = False
    text: str
    checkpoint: str | None = None
    use_ref_prompt: bool = False
    speed: float = 1.0
    num_step: int = 32
    seed: int = -1
    output_path: str | None = None


class EstimateRequest(BaseModel):
    text: str
    num_step: int = 32
    speed: float = 1.0


class CreateJobRequest(BaseModel):
    text: str
    title: str = ""
    checkpoint: str | None = None
    use_ref_prompt: bool = False
    speed: float = 1.0
    num_step: int = 32
    seed: int = -1


class RegenChunkRequest(BaseModel):
    text: str | None = None
    speed: float | None = None
    num_step: int | None = None
    seed: int = -1


@app.post("/api/training/release")
def release_for_training(x_cutline_training: str = Header(...)):
    if x_cutline_training != "local":
        raise HTTPException(403, "Local training only")
    with JOBS_LOCK:
        if any(j["status"] in ("running", "queued") for j in JOBS.values()):
            raise HTTPException(409, "Voice Studio is busy")
    GPU_WORKER.submit(unload_studio_model).result()
    return gpu_stats()


@app.get("/api/info")
def api_info():
    best_info = json.loads(BEST_JSON.read_text(encoding="utf-8")) if BEST_JSON.exists() else {}
    with JOBS_LOCK:
        recent = [
            {
                "job_id": j["job_id"],
                "title": j.get("title", ""),
                "status": j["status"],
                "total_chunks": len(j["chunks"]),
                "done_chunks": sum(1 for c in j["chunks"] if c["status"] == "done"),
            }
            for j in sorted(JOBS.values(), key=lambda x: x["job_id"], reverse=True)[:10]
        ]
    return {
        "pronunciation": True,
        "voices": list_voices(),
        "checkpoints": list_checkpoints(),
        "loaded_checkpoint": STATE["loaded_ckpt"],
        "has_ref_prompt": STATE["ref_clip"] is not None,
        "gpu_memory": gpu_stats(),
        "best_info": best_info.get("best_pure_lora"),
        "default_use_ref": False,
        "recent_jobs": recent,
    }


@app.post("/api/estimate")
def api_estimate(req: EstimateRequest):
    if not req.text.strip():
        return {"char_count": 0, "chunk_count": 0, "est_audio_min": 0.0, "est_gen_min": 0.0}
    return estimate_stats(req.text, req.num_step, req.speed)


@app.post("/api/speak")
def api_speak(req: SpeakRequest):
    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Текст хоосон байна.")
    ckpt_path = req.checkpoint if req.checkpoint is not None else default_checkpoint_path()
    seed = req.seed if req.seed >= 0 else int(time.time() * 1000) % 100000
    if req.output_path:
        out_path = Path(req.output_path)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        fname = out_path.name
    else:
        fname = f"voice_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{seed}.wav"
        out_path = GEN_DIR / fname
    audio_s, gen_s, used_seed = (_plain_synth if req.preview_plain else synth_one)(
        text, ckpt_path, req.use_ref_prompt, req.speed, req.num_step, seed, out_path
    )
    return {
        "file": fname,
        "url": f"/audio/{fname}",
        "audio_s": round(audio_s, 2),
        "gen_s": round(gen_s, 2),
        "seed": used_seed,
        "text": text,
    }


@app.post("/api/jobs")
def api_create_job(req: CreateJobRequest):
    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Текст хоосон байна.")
    chunks = split_script_to_chunks(text)
    if not chunks:
        raise HTTPException(status_code=400, detail="Унших өгүүлбэр олдсонгүй.")

    ckpt_path = req.checkpoint if req.checkpoint is not None else default_checkpoint_path()
    job_id = datetime.now().strftime("%Y%m%d_%H%M%S")
    with JOBS_LOCK:
        while job_id in JOBS:
            job_id += "x"
        title = req.title.strip() or (chunks[0]["text"][:45] + ("..." if len(chunks[0]["text"]) > 45 else ""))
        job = {
            "job_id": job_id,
            "title": title,
            "checkpoint": ckpt_path,
            "use_ref_prompt": bool(req.use_ref_prompt),
            "speed": float(req.speed),
            "num_step": int(req.num_step),
            "seed": int(req.seed),
            "status": "queued",
            "started_at": None,
            "finished_at": None,
            "stop_requested": False,
            "merged_wav": None,
            "merged_mp3": None,
            "chunks": chunks,
        }
        JOBS[job_id] = job
        save_job_meta(job)

    t = threading.Thread(target=run_job_worker, args=(job_id,), daemon=True)
    t.start()
    return build_job_view(job)


@app.get("/api/jobs/{job_id}")
def api_get_job(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Ажил олдсонгүй.")
        return build_job_view(job)


@app.post("/api/jobs/{job_id}/stop")
def api_stop_job(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Ажил олдсонгүй.")
        job["stop_requested"] = True
        save_job_meta(job)
        return build_job_view(job)


@app.post("/api/jobs/{job_id}/resume")
def api_resume_job(job_id: str):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Ажил олдсонгүй.")
        if job["status"] == "running":
            return build_job_view(job)
        for c in job["chunks"]:
            if c["status"] in ("error", "running"):
                c["status"] = "pending"
                c["error"] = None
        job["finished_at"] = None
        save_job_meta(job)
    t = threading.Thread(target=run_job_worker, args=(job_id,), daemon=True)
    t.start()
    return build_job_view(job)


@app.post("/api/jobs/{job_id}/chunks/{idx}/regen")
def api_regen_chunk(job_id: str, idx: int, req: RegenChunkRequest):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job or idx < 0 or idx >= len(job["chunks"]):
            raise HTTPException(status_code=404, detail="Өгүүлбэр олдсонгүй.")
        chunk = job["chunks"][idx]
        if req.text is not None and req.text.strip():
            chunk["text"] = req.text.strip()
        text = chunk["text"]
        ckpt = job["checkpoint"]
        use_ref = job["use_ref_prompt"]
        speed = float(req.speed) if req.speed is not None else job["speed"]
        num_step = int(req.num_step) if req.num_step is not None else job["num_step"]
        out_wav = JOBS_DIR / job_id / chunk["wav_file"]

    audio_s, gen_s, used_seed = synth_one(text, ckpt, use_ref, speed, num_step, req.seed, out_wav)
    with JOBS_LOCK:
        chunk["status"] = "done"
        chunk["audio_s"] = round(audio_s, 2)
        chunk["gen_s"] = round(gen_s, 2)
        chunk["seed"] = used_seed
        chunk["error"] = None
        job["merged_wav"] = None
        job["merged_mp3"] = None
        save_job_meta(job)
        return build_job_view(job)


@app.post("/api/jobs/{job_id}/merge")
def api_merge_job(job_id: str, make_mp3: bool = True):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Ажил олдсонгүй.")
        done_chunks = [dict(c) for c in job["chunks"] if c["status"] == "done"]

    if not done_chunks:
        raise HTTPException(status_code=400, detail="Бэлэн болсон аудио алга.")

    job_dir = JOBS_DIR / job_id
    merged_wav_name = f"merged_{job_id}.wav"
    merged_wav_path = job_dir / merged_wav_name
    sr = 24000

    with sf.SoundFile(str(merged_wav_path), mode="w", samplerate=sr, channels=1, subtype="PCM_16") as writer:
        for idx, c in enumerate(done_chunks):
            wav_p = job_dir / c["wav_file"]
            if not wav_p.exists():
                continue
            data, file_sr = sf.read(str(wav_p), dtype="float32")
            if data.ndim > 1:
                data = data.mean(axis=1)
            writer.write(data)
            if idx < len(done_chunks) - 1:
                pause_samples = int(c.get("pause_after_s", 0.18) * sr)
                if pause_samples > 0:
                    writer.write(np.zeros(pause_samples, dtype=np.float32))

    merged_mp3_name = None
    if make_mp3:
        merged_mp3_name = f"merged_{job_id}.mp3"
        merged_mp3_path = job_dir / merged_mp3_name
        subprocess.check_call(
            ["ffmpeg", "-y", "-v", "error", "-i", str(merged_wav_path), "-b:a", "192k", str(merged_mp3_path)]
        )

    with JOBS_LOCK:
        job["merged_wav"] = merged_wav_name
        job["merged_mp3"] = merged_mp3_name
        save_job_meta(job)
        return build_job_view(job)


@app.get("/jobs/{job_id}/files/{filename}")
def get_job_file(job_id: str, filename: str):
    safe_job = Path(job_id).name
    safe_file = Path(filename).name
    target = JOBS_DIR / safe_job / safe_file
    if not target.exists():
        raise HTTPException(status_code=404, detail="Файл олдсонгүй.")
    media = "audio/mpeg" if safe_file.endswith(".mp3") else "audio/wav"
    return FileResponse(target, media_type=media, filename=safe_file)


@app.get("/audio/{filename}")
def get_audio(filename: str):
    safe = Path(filename).name
    target = GEN_DIR / safe
    if not target.exists():
        raise HTTPException(status_code=404, detail="Файл олдсонгүй.")
    return FileResponse(target, media_type="audio/wav", filename=safe)


@app.get("/", response_class=HTMLResponse)
def index():
    return HTML_PAGE


HTML_PAGE = """<!doctype html>
<html lang="mn">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Миний Хоолой — Local Voice Studio</title>
<style>
  :root { --bg:#0b0f17; --panel:#131a26; --border:#243045; --text:#eef2f8; --muted:#8c9bb3; --accent:#4f8cff; --green:#36c77c; --warn:#f0a940; --err:#f85149; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; background:radial-gradient(circle at top,#142038 0%,#0b0f17 55%); color:var(--text); font-family:system-ui,-apple-system,Segoe UI,sans-serif; min-height:100vh; }
  .wrap { max-width:960px; margin:0 auto; }
  header { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:20px; }
  h1 { margin:0; font-size:24px; }
  .pill { background:rgba(54,199,124,.15); color:var(--green); border:1px solid rgba(54,199,124,.35); padding:4px 12px; border-radius:999px; font-size:12px; font-weight:600; }
  .panel { background:var(--panel); border:1px solid var(--border); border-radius:16px; padding:20px; margin-bottom:18px; box-shadow:0 12px 30px rgba(0,0,0,.35); }
  .top-actions { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:10px; }
  .est-pill { font-size:12px; color:var(--muted); background:#0b0f17; border:1px solid var(--border); padding:5px 12px; border-radius:999px; }
  .est-pill b { color:var(--text); }
  textarea#text { width:100%; min-height:170px; background:#0b0f17; color:var(--text); border:1px solid var(--border); border-radius:12px; padding:14px; font-size:15px; line-height:1.55; resize:vertical; font-family:inherit; }
  textarea#text:focus { outline:none; border-color:var(--accent); }
  .controls { display:grid; grid-template-columns:repeat(auto-fit,minmax(175px,1fr)); gap:12px; margin-top:14px; }
  label { display:block; font-size:12px; color:var(--muted); margin-bottom:5px; }
  select, input[type=number], input[type=range] { width:100%; background:#0b0f17; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:8px 10px; font-size:14px; }
  .row { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; margin-top:16px; }
  .check { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--text); cursor:pointer; }
  .btn-group { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
  button, .btn-link { background:linear-gradient(135deg,#4f8cff,#3b6de0); color:#fff; border:none; border-radius:10px; padding:10px 20px; font-size:14px; font-weight:600; cursor:pointer; transition:.15s; text-decoration:none; display:inline-flex; align-items:center; gap:6px; }
  button:hover, .btn-link:hover { filter:brightness(1.1); transform:translateY(-1px); }
  button:disabled { opacity:.5; cursor:wait; transform:none; }
  button.secondary, .btn-link.secondary { background:#1d2738; border:1px solid var(--border); color:var(--text); }
  button.green, .btn-link.green { background:linear-gradient(135deg,#2ea043,#238636); }
  button.danger { background:linear-gradient(135deg,#da3633,#b62324); }
  button.sm { padding:6px 12px; font-size:12px; border-radius:8px; }
  .prog-wrap { margin-top:6px; }
  .prog-head { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px; }
  .prog-pct { font-size:22px; font-weight:700; color:var(--green); }
  .prog-bar-bg { width:100%; height:14px; background:#0b0f17; border:1px solid var(--border); border-radius:999px; overflow:hidden; }
  .prog-bar-fill { height:100%; width:0%; background:linear-gradient(90deg,#4f8cff,#36c77c); transition:width .35s ease; }
  .prog-meta { display:flex; gap:16px; flex-wrap:wrap; font-size:13px; color:var(--muted); margin-top:10px; }
  .prog-meta b { color:var(--text); }
  .chunk-list { max-height:520px; overflow-y:auto; margin-top:14px; display:flex; flex-direction:column; gap:10px; padding-right:4px; }
  .chunk-card { background:#0b0f17; border:1px solid var(--border); border-radius:12px; padding:12px; }
  .chunk-card.running { border-color:var(--accent); }
  .chunk-card.done { border-color:rgba(54,199,124,.35); }
  .chunk-card.error { border-color:var(--err); }
  .chunk-top { display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:12px; color:var(--muted); margin-bottom:6px; }
  .chunk-text { width:100%; background:#111723; color:var(--text); border:1px solid #222c3f; border-radius:8px; padding:8px 10px; font-size:13px; font-family:inherit; resize:vertical; min-height:46px; }
  .chunk-actions { display:flex; align-items:center; gap:10px; margin-top:8px; flex-wrap:wrap; }
  .chunk-actions audio { flex:1; min-width:220px; height:34px; }
  .tag { padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; }
  .tag.pending { background:#1f293a; color:var(--muted); }
  .tag.running { background:rgba(79,140,255,.2); color:var(--accent); }
  .tag.done { background:rgba(54,199,124,.18); color:var(--green); }
  .tag.error { background:rgba(248,81,73,.2); color:var(--err); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Миний Хоолой — Local Voice Studio</h1>
      <div style="color:var(--muted);font-size:13px;margin-top:4px">1–2 цагийн урт скрипт дэмжинэ · Бүрэн оффлайн · RTX 4060 Ti</div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <a href="/eval/listen.html" target="_blank" style="color:var(--accent);text-decoration:none;font-size:13px;font-weight:600;border:1px solid var(--border);padding:5px 12px;border-radius:999px">📊 20 өгүүлбэр харьцуулах</a>
      <span class="pill">● 100% OFFLINE</span>
    </div>
  </header>

  <div class="panel">
    <div class="top-actions">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <label style="margin:0;cursor:pointer" class="btn-link secondary sm">
          📄 .TXT файл оруулах
          <input id="txtFile" type="file" accept=".txt,text/plain" style="display:none" onchange="loadTxtFile(event)" />
        </label>
        <select id="recentJobs" style="width:auto;padding:6px 10px;font-size:12px" onchange="if(this.value) openJob(this.value)">
          <option value="">🕒 Өмнөх ажлууд...</option>
        </select>
      </div>
      <div id="estBox" class="est-pill">Тооцоолж байна...</div>
    </div>

    <textarea id="text" placeholder="Монгол текст эсвэл 1–2 цагийн бичлэгийн бүтэн скриптийг энд хуулж тавина уу (Ctrl+Enter)..." oninput="scheduleEstimate()">Сайн байна уу? Энэ бол миний компьютер дээр бүрэн оффлайн сургасан өөрийн маань монгол дуу хоолой юм. Одоо би нэг болон хоёр цагийн урттай видеоны скриптийг ч хувиар хараад шууд уншуулж чадна.</textarea>

    <div class="controls">
      <div>
        <label for="voiceSel">🎙️ Дуу хоолой (Voice)</label>
        <select id="voiceSel" onchange="onVoiceChange()"></select>
      </div>
      <div>
        <label for="ckpt">Хувилбар (Checkpoint)</label>
        <select id="ckpt"></select>
      </div>
      <div>
        <label for="speed">Хурд: <span id="speedVal">1.00x</span></label>
        <input id="speed" type="range" min="0.75" max="1.35" step="0.05" value="1.0" oninput="speedVal.textContent=Number(this.value).toFixed(2)+'x'; scheduleEstimate()" />
      </div>
      <div>
        <label for="steps">Чанарын алхам (Steps)</label>
        <select id="steps" onchange="scheduleEstimate()">
          <option value="16">16 (Хамгийн хурдан)</option>
          <option value="32" selected>32 (Стандарт)</option>
          <option value="48">48 (Өндөр чанар)</option>
        </select>
      </div>
      <div>
        <label for="seed">Seed (-1 = санамсаргүй)</label>
        <input id="seed" type="number" value="-1" />
      </div>
    </div>

    <div class="row">
      <label class="check">
        <input id="useRef" type="checkbox" />
        Жишиг аудио хавсаргах
      </label>
      <div class="btn-group">
        <button id="startBtn" onclick="startJob()">▶ Уншуулж эхлэх</button>
      </div>
    </div>
  </div>

  <div id="jobPanel" class="panel" style="display:none">
    <div class="prog-wrap">
      <div class="prog-head">
        <div>
          <strong id="jobTitle">Боловсруулалт</strong>
          <span id="jobStatusTag" class="tag running" style="margin-left:8px">ажиллаж байна</span>
        </div>
        <div id="jobPct" class="prog-pct">0.0%</div>
      </div>
      <div class="prog-bar-bg"><div id="jobBar" class="prog-bar-fill"></div></div>
      <div class="prog-meta">
        <span>Явц: <b id="jobCount">0 / 0 хэсэг</b></span>
        <span>Өнгөрсөн: <b id="jobElapsed">00:00</b></span>
        <span>Үлдсэн (ETA): <b id="jobEta">--:--</b></span>
        <span>Бэлэн аудио: <b id="jobAudioDur">0.0 мин</b></span>
      </div>
      <div class="btn-group" style="margin-top:14px">
        <button id="stopBtn" class="danger sm" onclick="stopJob()" style="display:none">⏹ Зогсоох</button>
        <button id="resumeBtn" class="sm" onclick="resumeJob()" style="display:none">▶ Үргэлжлүүлэх</button>
        <button id="mergeBtn" class="green sm" onclick="mergeJob()" style="display:none">🔗 Бүгдийг нийлүүлэх (WAV + MP3)</button>
        <a id="dlWav" class="btn-link sm green" style="display:none" download>⬇ WAV татах</a>
        <a id="dlMp3" class="btn-link sm secondary" style="display:none" download>⬇ MP3 татах</a>
      </div>
      <div id="mergedPlayerWrap" style="margin-top:12px;display:none">
        <audio id="mergedPlayer" controls style="width:100%"></audio>
      </div>
    </div>

    <div id="chunkList" class="chunk-list"></div>
  </div>
</div>

<script>
let currentJobId = null;
let pollTimer = null;
let estTimer = null;
let lastChunksSignature = '';

function fmtSec(s) {
  if (s === null || s === undefined || isNaN(s)) return '--:--';
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
  return `${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
}

let VOICES_DATA = [];

function onVoiceChange() {
  const vslug = document.getElementById('voiceSel').value;
  const sel = document.getElementById('ckpt');
  sel.innerHTML = '';
  if (vslug === 'base') {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Base OmniVoice (LoRA-гүй)';
    sel.appendChild(opt);
    return;
  }
  const v = VOICES_DATA.find(x => x.slug === vslug);
  if (!v) return;
  v.checkpoints.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.path;
    opt.textContent = c.id;
    sel.appendChild(opt);
  });
}

async function init() {
  const res = await fetch('/api/info');
  const data = await res.json();
  VOICES_DATA = data.voices || [];
  const vsel = document.getElementById('voiceSel');
  vsel.innerHTML = '';
  VOICES_DATA.forEach(v => {
    const opt = document.createElement('option');
    opt.value = v.slug;
    opt.textContent = v.name;
    vsel.appendChild(opt);
  });
  const baseOpt = document.createElement('option');
  baseOpt.value = 'base';
  baseOpt.textContent = 'Base OmniVoice (LoRA-гүй)';
  vsel.appendChild(baseOpt);

  // Select voice owning loaded_checkpoint
  let matchedVoice = VOICES_DATA.find(v => v.checkpoints.some(c => c.path === data.loaded_checkpoint));
  if (matchedVoice) {
    vsel.value = matchedVoice.slug;
  }
  onVoiceChange();
  if (data.loaded_checkpoint) {
    document.getElementById('ckpt').value = data.loaded_checkpoint;
  }
  document.getElementById('useRef').checked = !!data.default_use_ref;
  refreshRecentJobs(data.recent_jobs || []);
  runEstimate();
}

function refreshRecentJobs(jobs) {
  const rj = document.getElementById('recentJobs');
  rj.innerHTML = '<option value="">🕒 Өмнөх ажлууд...</option>';
  jobs.forEach(j => {
    const o = document.createElement('option');
    o.value = j.job_id;
    o.textContent = `${j.job_id} (${j.done_chunks}/${j.total_chunks}) — ${j.title}`;
    rj.appendChild(o);
  });
}

function loadTxtFile(ev) {
  const file = ev.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    document.getElementById('text').value = reader.result;
    runEstimate();
  };
  reader.readAsText(file, 'utf-8');
}

function scheduleEstimate() {
  clearTimeout(estTimer);
  estTimer = setTimeout(runEstimate, 220);
}

async function runEstimate() {
  const text = document.getElementById('text').value;
  const num_step = parseInt(document.getElementById('steps').value, 10);
  const speed = parseFloat(document.getElementById('speed').value);
  const res = await fetch('/api/estimate', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({text, num_step, speed}),
  });
  const d = await res.json();
  document.getElementById('estBox').innerHTML =
    `<b>${d.char_count.toLocaleString()}</b> тэмдэгт · <b>${d.chunk_count}</b> өгүүлбэр · Аудио: <b>~${d.est_audio_min} мин</b> · Хугацаа: <b>~${d.est_gen_min} мин</b>`;
}

async function startJob() {
  const text = document.getElementById('text').value.trim();
  if (!text) return;
  const btn = document.getElementById('startBtn');
  btn.disabled = true;
  try {
    const res = await fetch('/api/jobs', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        text,
        checkpoint: document.getElementById('ckpt').value,
        use_ref_prompt: document.getElementById('useRef').checked,
        speed: parseFloat(document.getElementById('speed').value),
        num_step: parseInt(document.getElementById('steps').value, 10),
        seed: parseInt(document.getElementById('seed').value, 10),
      }),
    });
    const job = await res.json();
    if (!res.ok) throw new Error(job.detail || 'Алдаа гарлаа');
    lastChunksSignature = '';
    openJob(job.job_id, job);
  } catch (e) {
    alert(e.message);
  } finally {
    btn.disabled = false;
  }
}

async function openJob(jobId, initialData = null) {
  currentJobId = jobId;
  lastChunksSignature = '';
  document.getElementById('jobPanel').style.display = 'block';
  const job = initialData || await (await fetch(`/api/jobs/${jobId}`)).json();
  renderJob(job);
  clearInterval(pollTimer);
  if (job.status === 'running' || job.status === 'queued') {
    pollTimer = setInterval(pollJob, 900);
  }
}

async function pollJob() {
  if (!currentJobId) return;
  const res = await fetch(`/api/jobs/${currentJobId}`);
  if (!res.ok) return;
  const job = await res.json();
  renderJob(job);
  if (job.status !== 'running' && job.status !== 'queued') {
    clearInterval(pollTimer);
    if (job.status === 'done' && !job.merged_wav_url) {
      mergeJob();
    }
  }
}

function renderJob(job) {
  document.getElementById('jobTitle').textContent = job.title || job.job_id;
  document.getElementById('jobPct').textContent = `${job.percent.toFixed(1)}%`;
  document.getElementById('jobBar').style.width = `${job.percent}%`;
  document.getElementById('jobCount').textContent = `${job.done_chunks} / ${job.total_chunks} хэсэг`;
  document.getElementById('jobElapsed').textContent = fmtSec(job.elapsed_s);
  document.getElementById('jobEta').textContent = job.status === 'done' ? 'Дууссан' : fmtSec(job.eta_s);
  document.getElementById('jobAudioDur').textContent = `${(job.total_audio_s / 60).toFixed(1)} мин (${job.total_audio_s.toFixed(0)} сек)`;

  const tag = document.getElementById('jobStatusTag');
  const mapStatus = {
    queued: ['дараалалд', 'pending'],
    running: ['ажиллаж байна', 'running'],
    stopped: ['зогсоосон', 'error'],
    done: ['дууссан', 'done'],
    done_with_errors: ['алдаатай дууссан', 'error'],
  };
  const [stLabel, stCls] = mapStatus[job.status] || [job.status, 'pending'];
  tag.textContent = stLabel;
  tag.className = `tag ${stCls}`;

  const isRunning = job.status === 'running' || job.status === 'queued';
  document.getElementById('stopBtn').style.display = isRunning ? 'inline-flex' : 'none';
  document.getElementById('resumeBtn').style.display = (!isRunning && job.done_chunks < job.total_chunks) ? 'inline-flex' : 'none';
  document.getElementById('mergeBtn').style.display = (job.done_chunks > 0) ? 'inline-flex' : 'none';

  const dlW = document.getElementById('dlWav');
  const dlM = document.getElementById('dlMp3');
  const mpWrap = document.getElementById('mergedPlayerWrap');
  if (job.merged_wav_url) {
    dlW.href = job.merged_wav_url;
    dlW.style.display = 'inline-flex';
    mpWrap.style.display = 'block';
    const mp = document.getElementById('mergedPlayer');
    if (mp.getAttribute('src') !== job.merged_wav_url) mp.src = job.merged_wav_url;
  } else {
    dlW.style.display = 'none';
    mpWrap.style.display = 'none';
  }
  if (job.merged_mp3_url) {
    dlM.href = job.merged_mp3_url;
    dlM.style.display = 'inline-flex';
  } else {
    dlM.style.display = 'none';
  }

  // Update chunk cards in-place so audio playback & user edits are never interrupted
  const list = document.getElementById('chunkList');
  if (list.dataset.jobId !== job.job_id || list.children.length !== job.chunks.length) {
    list.dataset.jobId = job.job_id;
    list.innerHTML = '';
    job.chunks.forEach(c => {
      const card = document.createElement('div');
      card.id = `card_${c.idx}`;
      card.className = `chunk-card ${c.status}`;
      card.innerHTML = `
        <div class="chunk-top">
          <span><b>#${c.idx + 1}</b></span>
          <span id="tag_${c.idx}" class="tag ${c.status}"></span>
        </div>
        <textarea class="chunk-text" id="ct_${c.idx}"></textarea>
        <div class="chunk-actions">
          <div id="aud_${c.idx}" style="flex:1;min-width:220px"></div>
          <button class="secondary sm" onclick="regenChunk(${c.idx}, this)">🔄 Дахин уншуулах</button>
        </div>`;
      card.querySelector('textarea').value = c.text;
      list.appendChild(card);
    });
  }

  job.chunks.forEach(c => {
    const card = document.getElementById(`card_${c.idx}`);
    if (!card) return;
    const prevSig = card.dataset.sig || '';
    const newSig = `${c.status}:${c.url || ''}:${c.audio_s}:${c.gen_s}:${c.error || ''}`;
    if (prevSig === newSig) return;
    card.dataset.sig = newSig;
    card.className = `chunk-card ${c.status}`;
    const tagEl = document.getElementById(`tag_${c.idx}`);
    tagEl.className = `tag ${c.status}`;
    tagEl.textContent = c.status === 'done'
      ? `${c.audio_s}s (${c.gen_s}s-д)`
      : c.status === 'running' ? 'уншиж байна...'
      : c.status === 'error' ? `алдаа: ${c.error}` : 'хүлээж байна';

    const audEl = document.getElementById(`aud_${c.idx}`);
    if (c.url) {
      audEl.innerHTML = `<audio controls preload="none" src="${c.url}?t=${Date.now()}" style="width:100%;height:34px"></audio>`;
    } else {
      audEl.innerHTML = '<span style="font-size:12px;color:var(--muted)">Аудио үүсгэхийг хүлээж байна...</span>';
    }
  });
}

async function stopJob() {
  if (!currentJobId) return;
  await fetch(`/api/jobs/${currentJobId}/stop`, {method: 'POST'});
  pollJob();
}

async function resumeJob() {
  if (!currentJobId) return;
  await fetch(`/api/jobs/${currentJobId}/resume`, {method: 'POST'});
  pollTimer = setInterval(pollJob, 900);
  pollJob();
}

async function regenChunk(idx, btn) {
  if (!currentJobId) return;
  const ta = document.getElementById(`ct_${idx}`);
  btn.disabled = true;
  btn.textContent = '⏳...';
  try {
    const res = await fetch(`/api/jobs/${currentJobId}/chunks/${idx}/regen`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({text: ta ? ta.value : null}),
    });
    const job = await res.json();
    lastChunksSignature = '';
    renderJob(job);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔄 Дахин уншуулах';
  }
}

async function mergeJob() {
  if (!currentJobId) return;
  const mb = document.getElementById('mergeBtn');
  mb.disabled = true;
  mb.textContent = '⏳ Нийлүүлж байна...';
  try {
    const res = await fetch(`/api/jobs/${currentJobId}/merge`, {method: 'POST'});
    const job = await res.json();
    if (!res.ok) throw new Error(job.detail || 'Нийлүүлэхэд алдаа гарлаа');
    renderJob(job);
  } finally {
    mb.disabled = false;
    mb.textContent = '🔗 Бүгдийг нийлүүлэх (WAV + MP3)';
  }
}

document.getElementById('text').addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') startJob();
});
init();
</script>
</body>
</html>
"""


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=7860)
    ap.add_argument("--checkpoint", default=None)
    args = ap.parse_args()

    load_saved_jobs()
    ckpt = args.checkpoint if args.checkpoint is not None else default_checkpoint_path()
    # Cutline supplies the selected checkpoint in its first job.
    if os.environ.get("CUTLINE_LAZY_VOICE") != "1" or args.checkpoint is not None:
        GPU_WORKER.submit(load_studio_model, ckpt).result()
    print(f"\n>>> Local Voice Studio: http://{args.host}:{args.port} <<<\n", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
