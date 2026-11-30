import { useEffect, useRef, useState } from 'react'
import type { Ctx } from './App'
import { sb, hap, iso, monday, shrink, nice, ANGLES, type Angle, type Checkin } from './lib'
import { Ruler, Hold, useBack, Sheet } from './ui'
import { unlockAudio, beep, tone, loud } from './level'
import { loadPose, releasePose, detectVideo, detectPhoto, toCrop, type Pose, type Ang } from './pose'
import { Guide, turnClip } from './guide'
import { loadVoice, say, hush, durations, speakingUntil } from './voice'
import { nowWeight } from './Feed'
import Cropper from './Cropper'

// mesma silhueta do protótipo (viewBox 0 0 200 400)
const p = { sh: 46, wa: 33, hi: 34, ar: 18 }, c = 100
const BODY = `M${c-11} 76C${c-20} 84 ${c-p.sh+8} 86 ${c-p.sh} 98L${c-p.sh-24} 198C${c-p.sh-24} 204 ${c-p.sh-24+p.ar} 206 ${c-p.sh-22+p.ar} 200L${c-p.sh+12} 126C${c-p.wa-4} 156 ${c-p.wa} 178 ${c-p.wa} 200L${c-p.hi} 246L${c-25} 376H${c-7}L${c} 266L${c+7} 376H${c+25}L${c+p.hi} 246L${c+p.wa} 200C${c+p.wa} 178 ${c+p.wa+4} 156 ${c+p.sh-12} 126L${c+p.sh+22-p.ar} 200C${c+p.sh+24-p.ar} 206 ${c+p.sh+24} 204 ${c+p.sh+24} 198L${c+p.sh} 98C${c+p.sh-8} 86 ${c+20} 84 ${c+11} 76Z`

type Shot = { blob: Blob; url: string }
const PAUSE_MS = 1300 // depois de uma foto: "Foto tirada!" (aí a guia do próximo ângulo fala "Agora, fique de lado" e espera virar)

export default function CheckIn({ all: data, reload, mutate, toast, close }: Ctx & { close: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const timer = useRef(0)
  const [step, setStep] = useState<'cam' | 'form'>('cam')
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [angle, setAngle] = useState<Angle>('frente')
  const [shots, setShots] = useState<Partial<Record<Angle, Shot>>>({})
  const [count, setCount] = useState(0)
  const [err, setErr] = useState('')
  const week = iso(monday())
  const mine = data.checkins.filter(x => x.user_id === data.me)
  const existing = mine.find(x => x.week === week)
  const lastW = nowWeight({ data }, data.me)
  const [weight, setWeight] = useState(existing?.weight ?? lastW ?? 80)
  const [note, setNote] = useState(existing?.note ?? '')
  const [tag, setTag] = useState<'pre' | 'pos' | null>(existing?.photos.tag ?? null)
  const [noWeight, setNoWeight] = useState(existing ? existing.weight == null : false)
  const others = data.profiles.filter(p => p.id !== data.me)
  const [aud, setAud] = useState<string[]>(() => existing?.audience ?? others.map(p => p.username))
  const [busy, setBusy] = useState(false)
  const [crop, setCrop] = useState<string | null>(null)
  const [tips, setTips] = useState(() => { try { return !localStorage.getItem('frango.dicas3') } catch { return false } })
  const [sense, setSense] = useState<{ score: number; hint: string; ok: boolean; on: number; live: Pose | null } | null>(null)
  const meta = useRef<Partial<Record<Angle, { pose: Pose | null; lum: number }>>>({})
  const [voz, setVoz] = useState(() => { try { return localStorage.getItem('frango.voz') !== '0' } catch { return true } })
  const [gcount, setGcount] = useState(0) // 3-2-1 da guia (só mostra; não trava o sensor)
  const guide = useRef<Guide | null>(null)
  useBack(close)

  // referência = pose da foto mais antiga desse ângulo (a 1ª vez usa um alvo padrão, bem solto)
  const refPose = mine.find(x => x.photos.pose?.[angle])?.photos.pose?.[angle] ?? null
  // fantasma = última foto sua desse ângulo (de outra semana)
  const prevPath = [...mine].reverse().find(x => x.photos[angle] && x.week !== week)?.photos[angle]
  const ghost = prevPath ? data.urls[prevPath] : undefined

  const L = useRef({ angle, ref: refPose, facing, hold: false, done: false, shoot: () => {}, voz, shots })
  L.current = { angle, ref: refPose, facing, hold: count > 0 || !!crop || tips, done: !!shots[angle], shoot, voz, shots }
  const pauseUntil = useRef(0)

  // ---- guia por voz (src/guide.ts): fala o que corrigir, uma frase por vez; no alvo "Perfeito! Fique parado", 3-2-1 e foto.
  // Voz desligada: mesma guia, só que com os bips da câmera de ré.
  useEffect(() => {
    if (step !== 'cam') return
    let dead = false, raf = 0, last = 0, nextBeep = 0
    let score = -1, ok = false
    let lmk: Awaited<ReturnType<typeof loadPose>> | null = null
    const fake = import.meta.env.DEV ? (window as unknown as { __fakePose?: (t: number) => Pose | null }).__fakePose : undefined // bots
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      const s = L.current, v = video.current
      if (!fake && (!lmk || !v || v.readyState < 2 || !v.videoWidth)) return
      const paused = s.hold || s.done || s.angle === 'livre' || now < pauseUntil.current
      // bips (só com a voz desligada)
      if (s.voz || paused || score < 0) tone(false)
      else if (ok) tone(true)
      else if (score > 0 && now >= nextBeep) { tone(false); beep(2000, 70); hap(10); nextBeep = now + 1100 - 1000 * (score / 100) }
      else if (score === 0) tone(false)
      if (now - last < 90) return // ~11 fps de detecção
      last = now
      if (paused) { score = -1; ok = false; return }
      try {
        const mirror = s.facing === 'user'
        let g = guide.current
        if (!g || g.angle !== s.angle || g.mirror !== mirror) {
          // ângulo novo depois de uma foto: a guia abre com "Agora, fique de lado / vire de costas"
          g = guide.current = new Guide(s.angle as Ang, s.ref, mirror, durations(), now, Object.keys(s.shots).length ? turnClip(s.angle as Ang) : undefined)
          g.ext = speakingUntil // nunca fala por cima da apresentação nem do "Foto tirada! Agora, fique de lado."
        }
        const raw = fake ? null : detectVideo(lmk!, v!, now)
        const live = fake ? fake(now) : raw && toCrop(raw, v!.videoWidth, v!.videoHeight, mirror)
        const o = g.feed(live, now)
        if (o.say) {
          say(o.say, s.voz)
          const n = o.say === 'n3' ? 3 : o.say === 'n2' ? 2 : o.say === 'n1' ? 1 : 0
          if (n) { setGcount(n); if (!s.voz) beep(1600, 90) }
          if (o.say === 'mexeu') setGcount(0)
        }
        score = o.score; ok = o.ok
        setSense({ score: o.score, hint: o.hint, ok: o.ok, on: o.on, live })
        if (o.shoot) { setGcount(0); tone(false); s.shoot() }
      } catch { /* frame ruim: pula */ }
    }
    loadVoice().catch(() => {}).then(() => {
      if (dead) return
      // 1ª vez abrindo a câmera: apresenta
      if (!Object.keys(L.current.shots).length && L.current.angle === 'frente') say('ini', L.current.voz)
    })
    if (fake) raf = requestAnimationFrame(tick)
    else loadPose().then(m => { if (dead) return; lmk = m; raf = requestAnimationFrame(tick) }).catch(() => {})
    return () => { dead = true; cancelAnimationFrame(raf); tone(false); setSense(null); setGcount(0); guide.current = null }
  }, [step, facing])
  useEffect(() => { loud(true); return () => { loud(false); releasePose(); tone(false); hush() } }, []) // som no iPhone mesmo no silencioso
  // pose livre: 10 s sozinho, sem clicar em nada
  useEffect(() => {
    if (step !== 'cam' || angle !== 'livre' || shots.livre || err) return
    const t = setTimeout(() => countdown(10), Math.max(1500, speakingUntil() - performance.now() + 400)) // depois da fala "pose livre"
    return () => clearTimeout(t)
  }, [angle, step]) // eslint-disable-line react-hooks/exhaustive-deps

  const stopTimer = () => { clearInterval(timer.current); timer.current = 0; setCount(0) }
  useEffect(() => () => clearInterval(timer.current), [])

  useEffect(() => {
    if (step !== 'cam') return
    let dead = false
    ;(async () => {
      stream.current?.getTracks().forEach(t => t.stop())
      setErr('')
      try {
        // pedir o máximo faz o celular usar o sensor inteiro (sem zoom)
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 4096 }, height: { ideal: 4096 } }, audio: false })
        if (dead || !video.current) { s.getTracks().forEach(t => t.stop()); return }
        stream.current = s
        const tr = s.getVideoTracks()[0]
        const caps = (tr.getCapabilities?.() ?? {}) as { zoom?: { min: number } }
        if (caps.zoom) await tr.applyConstraints({ advanced: [{ zoom: caps.zoom.min } as MediaTrackConstraintSet] }).catch(() => {})
        video.current.srcObject = s
        await video.current.play()
      } catch (e) {
        if (dead) return
        const name = (e as Error)?.name ?? ''
        setErr(/NotAllowed|Security/i.test(name) ? 'O app não tem permissão pra câmera. Libera nas configurações ou usa a galeria.' : 'Não deu pra abrir a câmera. Usa a galeria.')
      }
    })()
    return () => { dead = true; stopTimer(); stream.current?.getTracks().forEach(t => t.stop()) }
  }, [facing, step])

  // foto = exatamente o recorte 3:4 que aparece na tela (sem editor)
  function shoot() {
    const v = video.current
    if (!v || !v.videoWidth) return
    const vw = v.videoWidth, vh = v.videoHeight
    const cw = Math.min(vw, vh * 0.75), ch = cw * 4 / 3
    const cv = document.createElement('canvas')
    cv.width = 1200; cv.height = 1600
    const g = cv.getContext('2d')!
    if (facing === 'user') { g.translate(1200, 0); g.scale(-1, 1) }
    g.drawImage(v, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, 1200, 1600)
    beep(2600, 250, 0.2); hap([30, 40, 80])
    cv.toBlob(b => b && addShot(b), 'image/jpeg', 0.88)
  }

  function addShot(blob: Blob) {
    setCrop(null)
    const a = angle
    meta.current[a] = undefined
    loadPose().then(m => detectPhoto(m, blob)).then(r => { meta.current[a] = r }).catch(() => {}) // pose da foto final (vira a referência)
    const next = { ...shots, [a]: { blob, url: URL.createObjectURL(blob) } }
    setShots(next)
    const rest = ANGLES.filter(x => !next[x])
    // voz: "Foto tirada!" e logo depois o que vem (vire de lado / de costas / pose livre / pronto)
    say('foto', voz)
    if (!rest.length || rest[0] === 'livre') setTimeout(() => say(rest.length ? 'livre' : 'fim', L.current.voz), (durations().foto ?? 0.8) * 1000 + 200)
    if (!rest.length) { setTimeout(() => setStep('form'), 2600); return } // todas → peso e nota
    pauseUntil.current = performance.now() + PAUSE_MS
    setTimeout(() => setAngle(rest[0]), 700)
    toast(rest[0] === 'livre' ? 'Agora pose livre: 10 segundos' : `Agora de ${rest[0]}`)
  }

  // botão: 3-2-1 e foto (pra quem quer tirar na mão)
  function countdown(secs = 3) {
    unlockAudio()
    if (timer.current || err) return
    let n = secs
    const tick = () => { setCount(n); if (voz && n <= 3) say(('n' + n) as 'n3' | 'n2' | 'n1', true); else beep(1600, 90) }
    tick()
    timer.current = window.setInterval(() => {
      n--
      if (n === 0) { stopTimer(); shoot() }
      else tick()
    }, 1000)
  }

  // galeria → editor de recorte
  async function native(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try { setCrop(URL.createObjectURL(await shrink(f, 2000))) } catch (er) { toast(nice(er), 'err') }
  }

  async function post() {
    setBusy(true)
    const sent: string[] = []
    try {
      const photos: Checkin['photos'] = { ...(existing?.photos ?? {}) }
      const pose = { ...(photos.pose ?? {}) }, lum = { ...(photos.lum ?? {}) }
      const replaced: string[] = []
      for (const a of ANGLES) {
        const s = shots[a]
        if (!s) continue
        const path = `${data.me}/${week}/${a}-${Date.now()}.jpg`
        const { error } = await sb.storage.from('fotos').upload(path, s.blob, { contentType: 'image/jpeg' })
        if (error) throw error
        sent.push(path)
        if (photos[a]) replaced.push(photos[a]!)
        photos[a] = path
        const m = meta.current[a]
        if (m?.pose) { pose[a] = m.pose; lum[a] = m.lum } else { delete pose[a]; delete lum[a] }
      }
      if (Object.keys(pose).length) { photos.pose = pose; photos.lum = lum } else { delete photos.pose; delete photos.lum }
      if (tag) photos.tag = tag; else delete photos.tag
      const w = noWeight ? null : weight
      const { error } = await sb.from('checkins').upsert({ user_id: data.me, week, weight: w, note: note.trim() || null, photos, ...(others.length > 1 ? { audience: aud.length === others.length ? null : aud } : {}) }, { onConflict: 'user_id,week' })
      if (error) throw error
      if (replaced.length) sb.storage.from('fotos').remove(replaced) // foto trocada na mesma semana: apaga a velha
      if (w != null) { // "peso atual" acompanha o check-in (se pesou)
        await sb.from('profiles').update({ weight_kg: w }).eq('id', data.me)
        mutate(d => ({ ...d, profiles: d.profiles.map(x => (x.id === data.me ? { ...x, weight_kg: w } : x)) }))
      }
      await reload()
      toast('Check-in postado. Bora, frango.')
      close()
    } catch (e) {
      if (sent.length) sb.storage.from('fotos').remove(sent) // não deixa foto órfã
      setBusy(false)
      toast('Não postou. ' + nice(e), 'err')
    }
  }

  const n = Object.keys(shots).length
  const closeTips = () => { unlockAudio(); setTips(false); try { localStorage.setItem('frango.dicas3', '1') } catch { /* */ } }

  return (
    <div className="overlay">
      {step === 'cam' ? (
        <div className="cam" onPointerDown={() => unlockAudio()}>
          <div className="cam-top">
            <button className="ib" onClick={close}>Fechar</button>
            <span className="pill">{n}/{ANGLES.length} fotos</span>
            <button className={'ib' + (n ? ' g' : '')} onClick={() => { stopTimer(); setStep('form'); hap(8) }}>{n ? 'Próximo' : 'Pular'}</button>
          </div>

          <div className="frame">
            <video ref={video} playsInline muted autoPlay className={facing === 'user' ? 'mirror' : ''} />
            {ghost && <img src={ghost} className="ghost" alt="" />}
            {/* molde: esqueleto da tua 1ª foto desse ângulo (fica de lado no "lado"); sem foto ainda, o boneco só na frente */}
            {!refPose && angle === 'frente' && <svg viewBox="0 0 200 400" className="outline" aria-hidden="true"><circle cx="100" cy="50" r="23" /><path d={BODY} /></svg>}
            <svg viewBox="0 0 300 400" className="skel" aria-hidden="true">
              <line x1="150" y1="0" x2="150" y2="400" className="center" />
              {refPose && angle !== 'livre' && <Skel pose={refPose} cls="ref" />}
              {sense?.live && <Skel pose={sense.live} cls={'live' + (sense.ok ? ' ok' : '')} />}
            </svg>
            {shots[angle] && <img src={shots[angle]!.url} className="taken" alt="" />}
            {(count || gcount) > 0 && <div className="count" key={count || gcount}>{count || gcount}</div>}
            {err && <div className="err">{err}</div>}
          </div>

          {/* status: uma frase grande + barra que enche conforme encaixa */}
          <div className={'radar' + (sense?.ok ? ' ok' : '')}>
            <b>{shots[angle] ? '✓ Foto tirada' : angle === 'livre' ? (count ? `Faz a pose! ${count}…` : 'Pose livre: faz a pose que quiser') : sense ? sense.hint : 'Carregando o sensor…'}</b>
            <i><u style={{ width: `${sense ? sense.score : 0}%` }} /></i>
            {gcount > 0 && angle !== 'livre' && !shots[angle] && <small>Fique parado…</small>}
          </div>

          <div className="chips">
            {ANGLES.map(a => <button key={a} className={(a === angle ? 'on ' : '') + (shots[a] ? 'done' : '')} onClick={() => { setAngle(a); hap(6); pauseUntil.current = performance.now() + 1500 }}>{shots[a] ? '✓ ' : ''}{a}</button>)}
          </div>

          <div className="row">
            <label className="ib">
              <input type="file" accept="image/*" onChange={native} hidden />
              Galeria
            </label>
            <button className="shoot" onClick={() => countdown(angle === 'livre' ? 10 : 3)} aria-label="Tirar foto agora" disabled={count > 0 || !!err} />
            <button className="ib" onClick={() => { stopTimer(); setFacing(f => (f === 'user' ? 'environment' : 'user')); hap(8) }}>Virar</button>
          </div>
          <div className="cam-links">
            <button className="wk" onClick={() => { const v = !voz; setVoz(v); if (!v) hush(); hap(6); try { localStorage.setItem('frango.voz', v ? '1' : '0') } catch { /* */ } }}>{voz ? '🔊 Voz ligada' : '🔇 Voz desligada (bips)'}</button>
            <button className="wk" onClick={() => { setTips(true); hap(6) }}>Como funciona?</button>
          </div>
        </div>
      ) : (
        <div className="sheet">
          <div className="cam-top">
            <button className="ib" onClick={() => setStep('cam')}>← Fotos</button>
            <span className="pill">Check-in</span>
            <button className="ib" onClick={close}>Fechar</button>
          </div>
          {n > 0 && <div className="thumbs">{ANGLES.map(a => shots[a] && <img key={a} src={shots[a]!.url} alt={a} />)}</div>}
          <h2 className="h center">Legenda</h2>
          <div className="chips">
            {([['pre', 'Pré-treino'], ['pos', 'Pós-treino']] as const).map(([k, l]) => <button key={k} className={tag === k ? 'on' : ''} onClick={() => { setTag(tag === k ? null : k); hap(6) }}>{l}</button>)}
          </div>
          <h2 className="h center">Peso de hoje</h2>
          <div className="chips"><button className={noWeight ? 'on' : ''} onClick={() => { setNoWeight(v => !v); hap(6) }}>{noWeight ? 'Sem peso hoje ✓' : 'Não pesei hoje'}</button></div>
          {!noWeight && <Ruler value={weight} onChange={setWeight} />}
          {!noWeight && lastW != null && <p className="hint center">{weight - lastW === 0 ? 'Igual à última.' : `${weight - lastW > 0 ? '+' : ''}${(weight - lastW).toFixed(1).replace('.', ',')} kg desde a última.`}</p>}
          {others.length > 1 && <>
            <h2 className="h center">Quem vê</h2>
            <div className="chips">
              {others.map(p => <button key={p.id} className={aud.includes(p.username) ? 'on' : ''} onClick={() => { setAud(a => (a.includes(p.username) ? (a.length > 1 ? a.filter(x => x !== p.username) : a) : [...a, p.username])); hap(6) }}>{p.name}</button>)}
            </div>
          </>}
          <h2 className="h">Como foi a semana?</h2>
          <textarea value={note} onChange={e => setNote(e.target.value)} placeholder="Supino 70, dieta ok, churrasco no sábado…" maxLength={280} rows={3} />
          <div className="hold-dock">
            <Hold label="Segura pra postar" onDone={post} busy={busy} />
          </div>
        </div>
      )}
      {tips && (
        <Sheet onClose={closeTips}>
          <h3 className="sheet-h">Igual câmera de ré</h3>
          <ol className="steps">
            <li><span className="n">1</span><span><b>Apoia o celular em pé</b> mais ou menos na altura do umbigo e <b>aumenta o volume</b>.</span></li>
            <li><span className="n">2</span><span><b>Escuta a voz.</b> Ela fala pra onde ir (direita, esquerda, mais perto, mais longe) do <b>teu</b> ponto de vista — não precisa olhar a tela, nem de costas.</span></li>
            <li><span className="n">3</span><span>No lugar certo ela fala <b>"Perfeito! Fique parado"</b>, conta 3, 2, 1 e a foto sai sozinha.</span></li>
            <li><span className="n">4</span><span>Aí ela pede <b>de lado</b>, depois <b>de costas</b>. As semanas seguintes usam a 1ª foto como molde, pra ficar sempre igual.</span></li>
            <li><span className="n">5</span><span>Por último, <b>pose livre</b>: o timer de 10 s começa sozinho. Faz a pose que quiser (bíceps, de lado, o que for).</span></li>
          </ol>
          <button className="btn big" onClick={closeTips}>Bora</button>
        </Sheet>
      )}
      {crop && <Cropper src={crop} aspect={3 / 4} outW={1200} title={`Ajustar · ${angle}`} onDone={addShot} onCancel={() => setCrop(null)} />}
    </div>
  )
}

// esqueleto (pontos do MediaPipe em 0..1 do recorte 3:4 → caixa 300×400)
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]]
function Skel({ pose, cls }: { pose: Pose; cls: string }) {
  const vis = (i: number) => pose[i] && pose[i][2] > 0.5
  const X = (i: number) => pose[i][0] * 300, Y = (i: number) => pose[i][1] * 400
  const head = vis(0) ? [X(0), Y(0)] : vis(11) && vis(12) ? [(X(11) + X(12)) / 2, (Y(11) + Y(12)) / 2 - Math.abs(X(11) - X(12)) * 0.9] : null
  const r = vis(11) && vis(12) ? Math.max(12, Math.abs(X(11) - X(12)) * 0.32) : 16
  return (
    <g className={cls}>
      {BONES.filter(([a, b]) => vis(a) && vis(b)).map(([a, b]) => <line key={a + '-' + b} x1={X(a)} y1={Y(a)} x2={X(b)} y2={Y(b)} />)}
      {head && <circle cx={head[0]} cy={head[1]} r={r} />}
      {[11, 12, 23, 24].filter(vis).map(i => <circle key={i} className="j" cx={X(i)} cy={Y(i)} r={5} />)}
    </g>
  )
}
