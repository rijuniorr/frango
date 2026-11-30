// Voz da guia (falas da Fish em public/voz, geradas por tools/voz.py). Toca pelo mesmo AudioContext dos bips
// (já destravado no toque que abre a câmera, inclusive no iPhone). Uma fala nunca toca por cima da outra.
import { audioCtx, unlockAudio } from './level'
import type { Clip } from './guide'

let dur: Record<string, number> = {}
const bufs = new Map<string, AudioBuffer>()
let loading: Promise<void> | null = null
let busyUntil = 0 // performance.now() em que a fala atual termina
let cur: AudioBufferSourceNode | null = null

export const durations = () => dur
export const speakingUntil = () => busyUntil

// baixa e decodifica tudo quando a câmera abre (~440 KB, fica no cache do navegador/service worker)
export function loadVoice() {
  loading ??= (async () => {
    dur = await (await fetch('./voz/dur.json')).json()
    unlockAudio()
    const ac = audioCtx()
    if (!ac) return
    await Promise.all(Object.keys(dur).map(async id => {
      try { bufs.set(id, await ac.decodeAudioData(await (await fetch(`./voz/${id}.mp3`)).arrayBuffer())) } catch { /* fala que não baixou: segue sem ela */ }
    }))
  })()
  loading.catch(() => { loading = null })
  return loading
}

// toca agora (corta nada: se tem fala tocando, quem chama já esperou — a guia controla o tempo)
export function say(id: Clip, on = true) {
  const d = (dur[id] ?? 1.2) * 1000
  busyUntil = performance.now() + d
  if (import.meta.env.DEV) ((window as unknown as { __said?: string[] }).__said ??= []).push(id) // bots conferem a ordem
  if (!on) return
  const ac = audioCtx(), b = bufs.get(id)
  if (!ac || !b) return
  if (ac.state !== 'running') ac.resume()
  const s = ac.createBufferSource(), g = ac.createGain()
  g.gain.value = 1
  s.buffer = b; s.connect(g).connect(ac.destination); s.start()
  cur = s
}
export function hush() { try { cur?.stop() } catch { /* */ } cur = null; busyUntil = 0 }
