import os
import io
import json
import math
import base64
import requests
import numpy as np
from PIL import Image, ImageFilter, ImageStat
from flask import Flask, request, jsonify, render_template, send_from_directory
from flask_cors import CORS
from dotenv import load_dotenv
from PIL.ExifTags import TAGS

load_dotenv()

app = Flask(__name__)
CORS(app)

SIGHTENGINE_API_USER   = os.getenv("SIGHTENGINE_API_USER", "")
SIGHTENGINE_API_SECRET = os.getenv("SIGHTENGINE_API_SECRET", "")
SIGHTENGINE_URL        = "https://api.sightengine.com/1.0/check.json"
MAX_SIZE_PX            = 2048  # cap longest side before upload

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def to_jpeg_bytes(raw_bytes: bytes) -> bytes:
    """Convert any PIL-readable image to RGB JPEG bytes for API + heuristic."""
    img = Image.open(io.BytesIO(raw_bytes))
    # Handle animated GIF → first frame
    if hasattr(img, 'n_frames') and img.n_frames > 1:
        img.seek(0)
    # Flatten alpha / palette to RGB
    if img.mode in ('RGBA', 'LA', 'P'):
        background = Image.new('RGB', img.size, (255, 255, 255))
        if img.mode == 'P':
            img = img.convert('RGBA')
        background.paste(img, mask=img.split()[-1] if img.mode in ('RGBA', 'LA') else None)
        img = background
    elif img.mode != 'RGB':
        img = img.convert('RGB')
    # Resize if very large
    w, h = img.size
    if max(w, h) > MAX_SIZE_PX:
        ratio = MAX_SIZE_PX / max(w, h)
        img = img.resize((int(w * ratio), int(h * ratio)), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format='JPEG', quality=92)
    return buf.getvalue()


def verdict_from_score(score: float) -> str:
    if score >= 75:
        return "FAKE"
    elif score >= 40:
        return "LIKELY FAKE"
    return "REAL"


def color_from_score(score: float) -> str:
    if score >= 75:
        return "#ff4d6d"
    elif score >= 40:
        return "#ffa500"
    return "#00d26a"


# ---------------------------------------------------------------------------
# Sightengine detection
# ---------------------------------------------------------------------------

def detect_sightengine(image_bytes: bytes, api_user: str, api_secret: str) -> dict:
    """Call Sightengine with genai + deepfake models."""
    # Normalise to JPEG regardless of original format
    jpeg_bytes = to_jpeg_bytes(image_bytes)
    params = {
        "models":     "genai,deepfake",
        "api_user":   api_user,
        "api_secret": api_secret,
    }
    files = {"media": ("image.jpg", jpeg_bytes, "image/jpeg")}

    resp = requests.post(SIGHTENGINE_URL, files=files, data=params, timeout=30)
    resp.raise_for_status()
    data = resp.json()

    if data.get("status") != "success":
        raise ValueError(f"Sightengine error: {data.get('error', {}).get('message', 'unknown')}")

    # ---- genai score ----
    genai_score = 0.0
    breakdown   = {}
    raw_type    = data.get("type", {})
    if isinstance(raw_type, dict):
        genai_score = float(raw_type.get("ai_generated", 0.0))

    # per-generator breakdown (may come back in a nested models key)
    raw_genai = data.get("genai", {})
    if isinstance(raw_genai, dict):
        if "prob" in raw_genai:
            genai_score = max(genai_score, float(raw_genai["prob"]))
        models_map = raw_genai.get("models", {})
        if isinstance(models_map, dict):
            breakdown = {k: round(float(v) * 100, 1) for k, v in models_map.items()}

    # ---- deepfake score ----
    deepfake_score = 0.0
    face_regions   = []
    raw_deepfake   = data.get("deepfake", {})
    if isinstance(raw_deepfake, dict):
        deepfake_score = float(raw_deepfake.get("score", 0.0))
        # collect face coordinates if present
        for face in raw_deepfake.get("faces", []):
            x = face.get("x", 0)
            y = face.get("y", 0)
            w = face.get("width", 0)
            h = face.get("height", 0)
            conf = face.get("score", deepfake_score)
            face_regions.append({"x": x, "y": y, "w": w, "h": h, "confidence": round(conf * 100, 1)})

    combined = max(genai_score, deepfake_score) * 100

    return {
        "confidence_fake":    round(combined, 1),
        "genai_score":        round(genai_score * 100, 1),
        "deepfake_score":     round(deepfake_score * 100, 1),
        "verdict":            verdict_from_score(combined),
        "verdict_color":      color_from_score(combined),
        "method":             "Sightengine API",
        "breakdown":          breakdown,
        "suspicious_regions": face_regions,
    }


# ---------------------------------------------------------------------------
# Gradient Covariance Matrix Analysis
# ---------------------------------------------------------------------------

def compute_gradient_covariance(img_rgb: np.ndarray) -> dict:
    """
    Implements the luminance + gradient covariance matrix technique:
      1. L(x,y) = 0.2126·R + 0.7152·G + 0.0722·B   (ITU-R BT.709)
      2. Sobel gradients Gx, Gy
      3. M = [Gx.flatten(), Gy.flatten()]ᵀ  (N×2 matrix)
      4. C = (1/N)·MᵀM  → 2×2 covariance matrix
    Real photos: high eigenvalue ratio (chaotic, diverse gradients)
    AI fakes:    low eigenvalue ratio (smooth, uniform gradients)
    """
    # Resize to a fixed size for speed & comparability
    h, w = 256, 256
    arr = img_rgb.astype(np.float32)

    # Step 1 — Luminance
    L = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]

    # Step 2 — Sobel gradients (manual convolution via numpy)
    # Pad L for convolution
    Lp = np.pad(L, 1, mode='edge')
    Gx = (-Lp[:-2, :-2] - 2*Lp[1:-1, :-2] - Lp[2:, :-2]
           + Lp[:-2, 2:] + 2*Lp[1:-1, 2:] + Lp[2:, 2:])
    Gy = (-Lp[:-2, :-2] - 2*Lp[:-2, 1:-1] - Lp[:-2, 2:]
           + Lp[2:, :-2] + 2*Lp[2:, 1:-1] + Lp[2:, 2:])

    # Step 3 — Flatten and build M (N×2)
    gx_flat = Gx.flatten()
    gy_flat = Gy.flatten()
    N = gx_flat.shape[0]
    # M shape: (N, 2)
    M = np.stack([gx_flat, gy_flat], axis=1)  # N×2

    # Step 4 — Covariance C = (1/N) · Mᵀ · M  → 2×2 matrix
    C = (M.T @ M) / N

    # Eigen-analysis
    eigenvalues = np.linalg.eigvalsh(C)          # sorted ascending
    lam_min = float(eigenvalues[0])
    lam_max = float(eigenvalues[1])

    # Ratio: real → high ratio (>3), fake → low ratio (<1.5)
    ratio = lam_max / (lam_min + 1e-9)
    # Gradient magnitude image for visualisation
    grad_mag = np.sqrt(Gx**2 + Gy**2)
    grad_norm = grad_mag / (grad_mag.max() + 1e-9)

    # Compute a "uniformity" score: std of grad_mag normalised
    grad_std  = float(np.std(grad_norm))
    grad_mean = float(np.mean(grad_norm))
    cv = grad_std / (grad_mean + 1e-9)   # coefficient of variation

    # Score: real images → high cv & high ratio → low fake score
    # AI images → low cv & low ratio → high fake score
    ratio_score  = max(0.0, 1.0 - min(ratio / 20.0, 1.0))   # normalise: ratio>20 → 0, ratio<1 → 1
    cv_score     = max(0.0, 1.0 - min(cv    / 2.0,  1.0))   # high cv → real
    fake_score   = (ratio_score * 0.6 + cv_score * 0.4) * 100.0

    return {
        "luminance_formula":   "L = 0.2126·R + 0.7152·G + 0.0722·B",
        "covariance_matrix":   [[round(float(C[0,0]),4), round(float(C[0,1]),4)],
                                [round(float(C[1,0]),4), round(float(C[1,1]),4)]],
        "eigenvalue_min":      round(lam_min, 4),
        "eigenvalue_max":      round(lam_max, 4),
        "eigenvalue_ratio":    round(ratio, 4),
        "gradient_cv":         round(cv, 4),
        "gradient_mean":       round(grad_mean, 4),
        "gradient_std":        round(grad_std, 4),
        "fake_score":          round(fake_score, 1),
        "interpretation":      (
            "AI-generated" if ratio < 2.0
            else "Suspicious" if ratio < 5.0
            else "Likely Real"
        ),
        "grad_norm":           grad_norm,   # keep for heatmap, removed before JSON
    }


def gradient_heatmap_b64(grad_norm: np.ndarray) -> str:
    """Convert normalised gradient magnitude to a false-colour heatmap PNG (base64)."""
    h, w = grad_norm.shape
    heat = np.zeros((h, w, 3), dtype=np.uint8)
    # False colour: black→blue→cyan→green→yellow→red
    t = grad_norm  # 0-1
    heat[:, :, 0] = np.clip(t * 2 * 255, 0, 255).astype(np.uint8)           # R
    heat[:, :, 1] = np.clip((t - 0.25) * 2 * 255, 0, 255).astype(np.uint8) # G
    heat[:, :, 2] = np.clip((1 - t) * 255, 0, 255).astype(np.uint8)         # B
    img = Image.fromarray(heat, mode='RGB')
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return base64.b64encode(buf.getvalue()).decode()


# ---------------------------------------------------------------------------
# Local heuristic fallback
# ---------------------------------------------------------------------------

def detect_local_heuristic(image_bytes: bytes) -> dict:
    """
    Multi-method heuristic: noise analysis + colour entropy + block coherence
    + Gradient Covariance Matrix (luminance-based Sobel + eigenvalue ratio).
    """
    jpeg_bytes = to_jpeg_bytes(image_bytes)
    img = Image.open(io.BytesIO(jpeg_bytes)).convert("RGB")
    w, h = img.size

    # Resize for speed
    thumb = img.resize((256, 256), Image.LANCZOS)
    arr   = np.asarray(thumb, dtype=np.float32)

    # 1. High-frequency noise via Laplacian
    gray  = thumb.convert("L")
    edges = gray.filter(ImageFilter.FIND_EDGES)
    edge_stat  = ImageStat.Stat(edges)
    edge_std   = edge_stat.stddev[0]
    noise_score = max(0.0, 1.0 - (edge_std / 60.0))

    # 2. Colour distribution entropy (channel-wise)
    entropy_scores = []
    for ch in range(3):
        hist = np.histogram(arr[:, :, ch], bins=64, range=(0, 255))[0]
        hist = hist / hist.sum() + 1e-9
        entropy_scores.append(-np.sum(hist * np.log2(hist)))
    avg_entropy = float(np.mean(entropy_scores))
    entropy_score = min(avg_entropy / 6.0, 1.0)

    # 3. Block artefact score (8×8 DCT-like block discontinuity)
    block_diffs = []
    small = np.asarray(thumb.convert("L").resize((128, 128)), dtype=np.float32)
    for row in range(0, 128 - 8, 8):
        for col in range(0, 128 - 8, 8):
            b1 = small[row:row+8, col:col+8].mean()
            b2 = small[row+8:row+16, col:col+8].mean()
            block_diffs.append(abs(b1 - b2))
    avg_block = float(np.mean(block_diffs)) if block_diffs else 0.0
    block_score = max(0.0, 1.0 - (avg_block / 20.0))

    # 4. Gradient Covariance Matrix
    gcm = compute_gradient_covariance(arr)
    gcm_fake_score = gcm["fake_score"] / 100.0  # normalise 0-1

    # Weighted composite (add gradient covariance)
    raw = (noise_score * 0.3) + (entropy_score * 0.25) + (block_score * 0.2) + (gcm_fake_score * 0.25)
    confidence = min(95.0, max(5.0, raw * 100.0))

    # Generate rough suspicious regions (centre quadrant if high score)
    suspicious_regions = []
    if confidence >= 40:
        suspicious_regions = [
            {"x": int(w * 0.2), "y": int(h * 0.2),
             "w": int(w * 0.6), "h": int(h * 0.6),
             "confidence": round(confidence, 1)}
        ]

    breakdown = {
        "noise_smoothness":        round(noise_score * 100, 1),
        "colour_entropy":          round(entropy_score * 100, 1),
        "block_coherence":         round(block_score * 100, 1),
        "gradient_uniformity":     round(gcm_fake_score * 100, 1),
    }

    return {
        "confidence_fake":    round(confidence, 1),
        "genai_score":        round(confidence, 1),
        "deepfake_score":     0.0,
        "verdict":            verdict_from_score(confidence),
        "verdict_color":      color_from_score(confidence),
        "method":             "Local Heuristic + Gradient Covariance (no API key)",
        "breakdown":          breakdown,
        "suspicious_regions": suspicious_regions,
        "disclaimer":         "⚠️ No API key configured. Uses noise, entropy, block & gradient covariance analysis. Add Sightengine credentials for precise results.",
    }


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/favicon.ico")
def favicon():
    return send_from_directory(os.path.join(app.root_path, 'static'),
                               'favicon.ico', mimetype='image/vnd.microsoft.icon')


@app.route("/status")
def status():
    """Tell the frontend whether server-side API keys are loaded."""
    has_keys = bool(SIGHTENGINE_API_USER and SIGHTENGINE_API_SECRET)
    return jsonify({"api_configured": has_keys})


@app.route("/ela", methods=["POST"])
def ela():
    """Error Level Analysis — re-save at low quality and compute pixel diff."""
    if "image" not in request.files:
        return jsonify({"error": "No image"}), 400
    try:
        raw = request.files["image"].read()
        orig = Image.open(io.BytesIO(to_jpeg_bytes(raw))).convert("RGB")

        # Re-save at low quality
        buf = io.BytesIO()
        orig.save(buf, format="JPEG", quality=75)
        buf.seek(0)
        recomp = Image.open(buf).convert("RGB")

        # Pixel-wise absolute difference, amplified
        orig_arr  = np.asarray(orig,    dtype=np.int16)
        recomp_arr= np.asarray(recomp,  dtype=np.int16)
        diff = np.abs(orig_arr - recomp_arr).astype(np.uint8)
        # Amplify so subtle differences are visible
        diff_amp = np.clip(diff * 10, 0, 255).astype(np.uint8)

        ela_img = Image.fromarray(diff_amp, mode="RGB")

        # Apply a colormap-like tint: map to a hot heatmap
        ela_arr = np.asarray(ela_img, dtype=np.float32)
        heat = np.zeros_like(ela_arr)
        intensity = ela_arr.mean(axis=2) / 255.0          # 0-1
        heat[:, :, 0] = np.clip(intensity * 2.5 * 255, 0, 255)         # R
        heat[:, :, 1] = np.clip((intensity - 0.4) * 2 * 255, 0, 255)   # G
        heat[:, :, 2] = np.clip((intensity - 0.7) * 3 * 255, 0, 255)   # B
        heatmap = Image.fromarray(heat.astype(np.uint8), mode="RGB")

        out_buf = io.BytesIO()
        heatmap.save(out_buf, format="JPEG", quality=90)
        b64 = base64.b64encode(out_buf.getvalue()).decode()
        return jsonify({"ela_image": f"data:image/jpeg;base64,{b64}"})
    except Exception as e:
        return jsonify({"error": str(e)}), 500



@app.route("/gradient", methods=["POST"])
def gradient_analysis():
    """
    Luminance + Gradient Covariance Matrix deepfake detection.
    Returns covariance matrix, eigenvalues, ratio, interpretation,
    and a false-colour gradient magnitude heatmap (base64 PNG).
    """
    if "image" not in request.files:
        return jsonify({"error": "No image"}), 400
    try:
        raw        = request.files["image"].read()
        jpeg_bytes = to_jpeg_bytes(raw)
        img        = Image.open(io.BytesIO(jpeg_bytes)).convert("RGB")
        img_resized = img.resize((256, 256), Image.LANCZOS)
        arr        = np.asarray(img_resized, dtype=np.float32)

        result     = compute_gradient_covariance(arr)
        grad_norm  = result.pop("grad_norm")  # remove ndarray before JSON
        heatmap_b64 = gradient_heatmap_b64(grad_norm)

        result["heatmap"] = f"data:image/png;base64,{heatmap_b64}"
        return jsonify(result)
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/metadata", methods=["POST"])
def metadata():
    """Extract EXIF metadata and flag AI-image red flags."""
    if "image" not in request.files:
        return jsonify({"error": "No image"}), 400
    try:
        raw = request.files["image"].read()
        img = Image.open(io.BytesIO(raw))

        exif_data = {}
        raw_exif  = img._getexif() if hasattr(img, "_getexif") else None
        if raw_exif:
            for tag_id, value in raw_exif.items():
                tag = TAGS.get(tag_id, str(tag_id))
                if isinstance(value, bytes):
                    try:
                        value = value.decode("utf-8", errors="replace")
                    except Exception:
                        value = repr(value)
                exif_data[tag] = str(value)[:120]

        # AI Red-flag checks
        red_flags = []
        if not exif_data:
            red_flags.append("No EXIF metadata found — AI images typically have none")
        else:
            if "Make" not in exif_data and "Model" not in exif_data:
                red_flags.append("No camera make/model — real photos always have this")
            if "GPSInfo" not in exif_data:
                red_flags.append("No GPS data — absent in most AI images")
            if "LensModel" not in exif_data and "LensSpecification" not in exif_data:
                red_flags.append("No lens information — suspicious for a real photo")
            if "DateTimeOriginal" not in exif_data:
                red_flags.append("No original capture timestamp")
            if "Flash" not in exif_data:
                red_flags.append("No flash metadata")

        return jsonify({
            "exif":       exif_data,
            "red_flags":  red_flags,
            "has_exif":   bool(exif_data),
            "flag_count": len(red_flags),
        })
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/analyze", methods=["POST"])
def analyze():
    if "image" not in request.files:
        return jsonify({"error": "No image file provided"}), 400

    file        = request.files["image"]
    image_bytes = file.read()

    # Accept API credentials from request headers (set by frontend settings)
    api_user   = request.headers.get("X-API-User",   "").strip() or SIGHTENGINE_API_USER
    api_secret = request.headers.get("X-API-Secret", "").strip() or SIGHTENGINE_API_SECRET

    try:
        if api_user and api_secret:
            result = detect_sightengine(image_bytes, api_user, api_secret)
            return jsonify(result)
        else:
            result = detect_local_heuristic(image_bytes)
            return jsonify(result)
    except ValueError as ve:
        # Sightengine returned a logical error — fall back to heuristic
        try:
            result = detect_local_heuristic(image_bytes)
            result["api_error"] = str(ve)
            return jsonify(result)
        except Exception as inner:
            return jsonify({"error": str(inner)}), 500
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


if __name__ == "__main__":
    port  = int(os.getenv("FLASK_PORT", 5001))
    debug = os.getenv("FLASK_DEBUG", "true").lower() == "true"
    print(f"🔍 Deepfake Detector running → http://localhost:{port}")
    app.run(host="0.0.0.0", port=port, debug=debug)
