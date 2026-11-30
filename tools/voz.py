"""Falas da guia do check-in (Fish, voz 2c0cfb2f "Voz mulher para anuncios", escolhida pelo Ricardo em 30/nov).
2 tomadas por fala; fica a que o whisper entende 100% e é mais curta. Sai public/voz/<id>.mp3 + public/voz/dur.json.
Uso: python tools/voz.py            (só gera o que falta; TOMADAS=1 economiza)"""
import json, os, re, subprocess, unicodedata
from pathlib import Path
import requests

PROJ = Path(__file__).resolve().parent.parent
OUT = PROJ / "public/voz"; RAW = PROJ / "tools/voz_raw"
OUT.mkdir(parents=True, exist_ok=True); RAW.mkdir(parents=True, exist_ok=True)
KEY = (Path.home() / ".fish_key").read_text(encoding="utf-8").strip()
VOZ = "2c0cfb2f5c5e4e55806d48c97b8e512f"
APARA = "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.03,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse"
ALTO = "loudnorm=I=-12:TP=-1:LRA=7"  # alto e claro no alto-falante do celular

# id → texto. Direção é SEMPRE do ponto de vista da pessoa (o app converte câmera/espelho/costas).
FALAS = {
    # lados (de frente e de costas)
    "dir1": "Um passo para a sua direita.", "dir2": "Vá mais para a sua direita.", "dirp": "Só um pouquinho para a direita.",
    "esq1": "Um passo para a sua esquerda.", "esq2": "Vá mais para a sua esquerda.", "esqp": "Só um pouquinho para a esquerda.",
    # de lado: andar pra onde o corpo aponta
    "fre1": "Dê um passo para a frente.", "fre2": "Mais para a frente.", "frep": "Só um pouquinho para a frente.",
    "tra1": "Dê um passo para trás.", "tra2": "Mais para trás.", "trap": "Só um pouquinho para trás.",
    # distância do celular
    "per1": "Chegue mais perto do celular.", "per2": "Aproxime-se mais.", "perp": "Só um pouquinho mais perto.",
    "lon1": "Afaste-se do celular.", "lon2": "Afaste-se mais.", "lonp": "Só um pouquinho mais longe.",
    # celular
    "incc": "Incline o celular um pouco para cima.", "incb": "Incline o celular um pouco para baixo.",
    # virar
    "vfre": "Fique de frente para o celular.", "vlad": "Agora, fique de lado.", "vcos": "Agora, vire de costas.",
    # estado
    "nvej": "Não estou te vendo. Fique na frente do celular.",
    "quase": "Quase lá.", "perf": "Perfeito! Fique parado.", "mexeu": "Opa, você se mexeu.",
    "n3": "Três.", "n2": "Dois.", "n1": "Um.", "foto": "Foto tirada!",
    "ini": "Vamos lá! Primeiro, de frente para o celular.",
    "livre": "Agora, a pose livre. Dez segundos. Faça a pose que quiser!",
    "fim": "Pronto! Todas as fotos tiradas.",
}
norm = lambda w: re.sub(r"[^a-z0-9 ]", "", unicodedata.normalize("NFKD", w.lower()).encode("ascii", "ignore").decode())
NUM = {"3": "tres", "2": "dois", "1": "um", "10": "dez"}


def gera(txt, dst):
    r = requests.post("https://api.fish.audio/v1/tts", timeout=300, headers={"Authorization": f"Bearer {KEY}", "model": "s1", "Content-Type": "application/json"},
                      json={"text": txt, "reference_id": VOZ, "format": "wav", "temperature": 0.6, "top_p": 0.8})
    r.raise_for_status(); dst.write_bytes(r.content)


def dur(p):
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)], capture_output=True, text=True).stdout)


if __name__ == "__main__":
    from faster_whisper import WhisperModel
    m = WhisperModel("small", device="cpu", compute_type="int8")
    durs = json.loads((OUT / "dur.json").read_text()) if (OUT / "dur.json").exists() else {}
    for fid, txt in FALAS.items():
        if (OUT / f"{fid}.mp3").exists() and fid in durs: continue
        esperado = norm(txt).split()
        cands = []
        for k in range(int(os.environ.get("TOMADAS", "2"))):
            raw = RAW / f"{fid}_t{k}.wav"; cut = RAW / f"{fid}_t{k}_cut.wav"
            if not raw.exists(): gera(txt, raw)
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(raw), "-af", APARA, "-ar", "44100", "-ac", "1", str(cut)], check=True)
            segs, _ = m.transcribe(str(cut), language="pt")
            dito = [NUM.get(w, w) for w in norm(" ".join(s.text for s in segs)).split()]
            ac = sum(w in dito for w in esperado) / len(esperado)
            cands.append((ac >= 0.99, round(ac, 2), -dur(cut), cut, ac, " ".join(dito)))
            print(f"{fid} t{k}: acerto {ac:.2f} {dur(cut):.2f}s | {' '.join(dito)}", flush=True)
        cands.sort(key=lambda z: (z[0], z[1], z[2]), reverse=True)
        best = cands[0]
        if not best[0]: print(f"  !! {fid}: nenhuma tomada 100% (melhor {best[4]:.2f}: {best[5]})")
        mp3 = OUT / f"{fid}.mp3"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(best[3]), "-af", ALTO + ",apad=pad_dur=0.05", "-ar", "44100", "-ac", "1", "-b:a", "64k", str(mp3)], check=True)
        durs[fid] = round(dur(mp3), 3)
        (OUT / "dur.json").write_text(json.dumps(durs, indent=1), encoding="utf-8")
    print("total", len(durs), "falas")
