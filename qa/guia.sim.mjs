// Simulação em malha fechada da guia por voz: uma pessoa virtual num mundo 3D obedece a voz e o teste
// confere se ela chega no alvo e a foto sai — frente, lado (virada pros 2 lados) e costas, câmera da frente e de trás.
// node qa/guia.sim.mjs   (sem navegador; roda a mesma src/guide.ts do app)
import { Guide, TEXT, tol, target } from '../src/guide.ts'
import { readFileSync, existsSync } from 'node:fs'

const DUR = existsSync('public/voz/dur.json') ? JSON.parse(readFileSync('public/voz/dur.json', 'utf8')) : {}
let seed = +(process.env.SEED ?? 7)
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd())

// ---- mundo: câmera em (0, Hc, 0) olhando +Z. X+ = direita da IMAGEM CRUA. Recorte 3:4 em pé, ~60° na vertical.
const TV = Math.tan(30 * Math.PI / 180)
const project = (P, X, Y, Z) => [0.5 + (X / Z) / (2 * 0.75 * TV), 0.5 + Math.tan(Math.atan2(P.Hc - Y, Z) + (P.pitch ?? 0)) / (2 * TV)]
// pessoa: X, Z (distância), Hc (altura do celular), ori ('frente'|'lado'|'costas'), dir (+1/-1: pra onde aponta na foto de lado, em X)
function render(P, mirror, noise = 0.006) {
  const pose = Array.from({ length: 33 }, () => [0.5, 0.5, 0])
  const hard = P.hard && P.ori === 'costas'
  if (hard && noise) noise *= 2
  const sw = P.ori === 'lado' ? 0.05 : hard ? 0.07 + rnd() * 0.15 : 0.2, hw = P.ori === 'lado' ? 0.04 : 0.15
  const fwd = P.ori === 'lado' ? P.dir : 0
  const r = P.ori === 'frente' ? -1 : 1 // direita DA PESSOA em X: de frente pra câmera = −X; de costas = +X
  const pts = {
    0: [fwd * 0.1, 1.62], 2: [fwd * 0.08 - r * 0.03, 1.66], 5: [fwd * 0.08 + r * 0.03, 1.66],
    11: [-r * sw, 1.45], 12: [r * sw, 1.45], 23: [-r * hw, 0.95], 24: [r * hw, 0.95],
    25: [-r * hw, 0.5], 26: [r * hw, 0.5], 27: [-r * hw, 0.08], 28: [r * hw, 0.08],
    29: [-r * hw - fwd * 0.05, 0.03], 30: [r * hw - fwd * 0.05, 0.03], 31: [-r * hw + fwd * 0.15, 0.03], 32: [r * hw + fwd * 0.15, 0.03],
  }
  for (const [i, [dx, y]] of Object.entries(pts)) {
    let [x, yy] = project(P, P.X + dx, y, P.Z)
    x += gauss() * noise; yy += gauss() * noise
    const inside = x > -0.02 && x < 1.02 && yy > -0.02 && yy < 1.02
    let v = inside ? 0.95 : 0.15
    if (+i <= 5) v = !inside ? 0.1 : P.ori === 'frente' ? 0.99 : P.ori === 'lado' ? 0.9 : hard ? 0.2 + rnd() * 0.78 : 0.2 + rnd() * 0.55 // de costas o detector às vezes "vê" rosto
    pose[i] = [mirror ? 1 - x : x, yy, v]
  }
  return pose
}
// erro REAL (sem tremida) em tolerâncias, pra conferir o resultado
function truth(P, g) {
  const p = render(P, g.mirror, 0)
  const m = (a, b) => [(p[a][0] + p[b][0]) / 2, (p[a][1] + p[b][1]) / 2]
  const s = m(11, 12), h = m(23, 24)
  const torso = Math.hypot((s[0] - h[0]) * 3, (s[1] - h[1]) * 4)
  const F = { top: 0.03, syMax: 0.45, hyMax: 0.85 }, sy = s[1], hy = h[1], top = sy - 0.6 * (hy - sy)
  return { x: ((s[0] + h[0]) / 2 - 0.5) / g.T.x, size: Math.log(torso / g.tgt.torso) / g.T.size, y: top < F.top ? -(1 + (F.top - top) / 0.04) : sy > F.syMax || hy > F.hyMax ? 1 + Math.max(sy - F.syMax, hy - F.hyMax) / 0.04 : 0 }
}

function frameOk(P, g) {
  const p = render(P, g.mirror, 0)
  const sy = (p[11][1] + p[12][1]) / 2, hy = (p[23][1] + p[24][1]) / 2
  return sy - 0.6 * (hy - sy) >= 0 && sy <= 0.47 && hy <= 0.87 // cabeça inteira, coxa aparece
}

// obedece a fala: reage 0,5 s depois que ela termina, com passo imperfeito (0,6×–1,4×)
function obey(P, clip, g) {
  const k = 0.6 + rnd() * 0.8
  const step = clip.endsWith('p') ? 0.1 : clip.endsWith('2') ? 0.45 : 0.3
  const right = P.ori === 'frente' ? -1 : 1 // direita da pessoa em X
  if (clip.startsWith('dir')) P.X += right * step * k
  if (clip.startsWith('esq')) P.X -= right * step * k
  if (clip.startsWith('fre')) P.X += P.dir * step * k
  if (clip.startsWith('tra')) P.X -= P.dir * step * k
  if (clip.startsWith('per')) P.Z -= step * 1.2 * k
  if (clip.startsWith('lon')) P.Z += step * 1.2 * k
  if (clip === 'incc') P.pitch = (P.pitch ?? 0) + 0.09 * k // inclina pra cima: a câmera olha mais pro alto → corpo desce na tela
  if (clip === 'incb') P.pitch = (P.pitch ?? 0) - 0.09 * k
  if (['vfre', 'vlad', 'vcos'].includes(clip)) P.ori = g.angle
  if (clip === 'nvej') { P.X *= 0.3 * k; P.Z = Math.max(P.Z, 1.3); P.pitch = (P.pitch ?? 0) * 0.5 } // vai até o celular, entra na frente e endireita ele
  P.Z = Math.max(0.5, P.Z)
}

const res = []
const ok = (n, c, i = '') => res.push(`${c ? 'OK  ' : 'FALHA'} ${n} ${i}`)

if (existsSync('public/voz/dur.json')) {
  const miss = Object.keys(TEXT).filter(k => !(k in DUR))
  ok('todas as falas têm áudio', !miss.length, miss.join(','))
}

let T = 0; const t0 = () => T
function run({ angle, mirror, dir = 1, start, ref = null, wrongOri = false, maxT = 45000, sway = false }) {
  const P = { ...start, ori: wrongOri ? (angle === 'frente' ? 'costas' : 'frente') : angle, dir }
  let sway0 = null, X0 = 0, moving = false, needless = 0
  const g = new Guide(angle, ref, mirror, DUR, 0)
  if (process.env.DBG2) { const rd = g.read.bind(g); g.read = p => { const x = rd(p); if (x && x[0].e === -3) console.log("CORTE", JSON.stringify(p && [p[11], p[12], p[23], p[24]]), t0()); return (g.lastRead = x) } }
  const said = []
  let pend = null, shotAt = null, flips = 0, good = 0, bad = 0
  for (let t = 0; t < maxT; t += 90) { T = t // ~11 quadros por segundo, igual ao app
    if (pend && t >= pend.at) {
      const before = truth(P, g)
      obey(P, pend.clip, g)
      const after = truth(P, g)
      const ax = /^(dir|esq|fre|tra)/.test(pend.clip) ? 'x' : /^(per|lon)/.test(pend.clip) ? 'size' : /^inc/.test(pend.clip) ? 'y' : null
      if (ax) { if (Math.abs(after[ax]) < Math.abs(before[ax])) good++; else bad++ }
      pend = null
    }
    // balança o corpo por 6 s assim que a contagem começa (5 cm pra lá e pra cá)
    if (sway && g.phase === 'count' && sway0 == null) { sway0 = t; X0 = P.X }
    moving = sway0 != null && t - sway0 < 6000
    if (sway0 != null) P.X = moving ? X0 + 0.05 * Math.sin(2 * Math.PI * 1.5 * (t - sway0) / 1000) : X0
    const o = g.feed(render(P, mirror), t)
    if (o.say) {
      const prev = said[said.length - 1]
      if (prev && t < prev.end - 1) return { fail: `fala em cima da outra: ${prev.clip} → ${o.say} em ${t} ms` }
      if (o.say.startsWith('inc')) { const q0 = render(P, g.mirror, 0), sy0 = (q0[11][1] + q0[12][1]) / 2, hy0 = (q0[23][1] + q0[24][1]) / 2; if (sy0 - 0.6 * (hy0 - sy0) >= 0.04 && sy0 <= 0.44 && hy0 <= 0.84) { needless++; /* corpo folgado dentro do quadro (≥1% de margem) */ if (process.env.DBG2) { const q = render(P, g.mirror, 0), sy = (q[11][1] + q[12][1]) / 2, hy = (q[23][1] + q[24][1]) / 2; console.log('À TOA', o.say, 'top real', (sy - 0.6 * (hy - sy)).toFixed(3), 'hy', hy.toFixed(3), 'guia top', (g.sm.sy - 0.6 * (g.sm.hy - g.sm.sy)).toFixed(3), 'ult. ordem', said.at(-1)?.clip, 'há', t - (said.at(-1)?.t ?? 0), 'ms', JSON.stringify(g.lastRead), 'cels', g.cels, 'ombro vis', q[11][2]) } } }
      said.push({ t, clip: o.say, end: t + (DUR[o.say] ?? 1.2) * 1000, dbg: `${o.say}{${g.streak.key}/${g.streak.n}/${g.streak.e0.toFixed(1)} x${(g.lastX / g.T.x).toFixed(1)} ${g.miss >= 8 ? 'SUMIU' : ''} ${P.ori} [${g.votes.map(v => v ? v[0] : "-").join("")}] t${g.turns}}` })
      if (!['perf', 'n3', 'n2', 'n1', 'mexeu', 'foto', 'quase'].includes(o.say)) pend = { at: t + (DUR[o.say] ?? 1.2) * 1000 + 500, clip: o.say }
      const p2 = said[said.length - 2]
      if (p2 && ((p2.clip.startsWith('dir') && o.say.startsWith('esq')) || (p2.clip.startsWith('esq') && o.say.startsWith('dir')) || (p2.clip.startsWith('fre') && o.say.startsWith('tra')) || (p2.clip.startsWith('tra') && o.say.startsWith('fre')))) flips++
    }
    if (o.shoot) { shotAt = t; break }
  }
  return { shotAt, said, err: truth(P, g), good, bad, flips, movingAtShot: moving, frame: frameOk(P, g), needless }
}

// pose no ponto ideal do alvo padrão (torso 0,29 da altura, ombro em 27%) = "1ª foto boa" que vira molde
function ideal(angle, dir = 1) {
  const P = { X: 0, Z: 0.5 / (0.29 * 2 * TV), Hc: 0, ori: angle, dir }
  P.Hc = 1.45 + (0.27 - 0.5) * 2 * TV * P.Z
  return P
}

const CASES = []
for (const angle of ['frente', 'lado', 'costas'])
  for (const mirror of [true, false])
    for (const dir of angle === 'lado' ? [1, -1] : [1])
      for (const withRef of [false, true])
        for (let k = 0; k < 6; k++) CASES.push({ angle, mirror, dir, withRef, k })

let fails = 0, incN = 0, incAll = 0
const times = []
for (const c of CASES) {
  const start = { X: (rnd() - 0.5) * 1.2, Z: 0.9 + rnd() * 2.4, Hc: 0.75 + rnd() * 0.5 }
  const ref = c.withRef ? render(ideal(c.angle, c.dir), c.mirror, 0) : null
  const r = run({ angle: c.angle, mirror: c.mirror, dir: c.dir, start, ref, wrongOri: c.k === 0, maxT: c.k === 0 ? 60000 : 45000 })
  const name = `${c.angle}${c.angle === 'lado' ? (c.dir > 0 ? '→' : '←') : ''} ${c.mirror ? 'frontal' : 'traseira'} ${c.withRef ? 'c/ molde' : '1ª vez'} #${c.k}`
  if (r.fail) { ok(name, false, r.fail); fails++; continue }
  incN += r.needless; incAll += r.said.filter(s => s.clip.startsWith('inc')).length
  const inTol = r.shotAt != null && Math.abs(r.err.x) <= 1.6 && Math.abs(r.err.size) <= 1.6 && (Math.abs(r.err.y) <= 1.6 || r.frame)
  const dirOk = r.bad <= Math.max(c.k === 0 ? 5 : 2, r.good * 0.15) // #0 começa virado errado; de lado sem ver nariz/pé a guia chuta e se corrige: até 2
  if (!inTol || !dirOk || r.flips > 2) {
    fails++
    if (process.env.DBG) console.log(name, r.said.map(s => s.dbg).join(' '))
    ok(name, false, `foto ${r.shotAt ?? 'NÃO SAIU'} ms | erro x ${r.err.x.toFixed(1)} tam ${r.err.size.toFixed(1)} alt ${r.err.y.toFixed(1)} | ordens certas ${r.good} erradas ${r.bad} vai-e-volta ${r.flips} | ${r.said.map(s => s.clip).join(' ')}`)
  } else times.push(r.shotAt)
}
ok('nunca pede pra inclinar o celular SEM PRECISAR (cabeça/coxa dentro do quadro)', incN === 0, `${incN} pedidos à toa em ${CASES.length} sessões (${incAll} pedidos no total, todos com corpo saindo do quadro)`)
ok(`${CASES.length} sessões simuladas chegam no alvo e a foto sai`, fails === 0, `${CASES.length - fails}/${CASES.length}`)
times.sort((a, b) => a - b)
if (times.length) ok('tempo até a foto (mediana / pior)', times[Math.floor(times.length / 2)] < 25000 && times[times.length - 1] < 60000, `${(times[Math.floor(times.length / 2)] / 1000).toFixed(1)} s / ${(times[times.length - 1] / 1000).toFixed(1)} s`)

// ---- feedback 30/nov: celular inclinado na pia, costas com esqueleto ruim, corpo balançando na contagem
{
  let f = 0, n = 0, celMax = 0, turnMax = 0, blur = 0
  const bad = []
  for (const angle of ['frente', 'lado', 'costas']) for (const mirror of [true, false]) for (let k = 0; k < 8; k++) {
    // celular apoiado torto (±14°) em altura qualquer; na pia só dá pra inclinar
    const start = { X: (rnd() - 0.5) * 0.8, Z: 1.1 + rnd() * 1.6, Hc: 0.7 + rnd() * 0.6, pitch: (rnd() - 0.5) * 0.5, sink: true }
    const ref = k % 2 ? render(ideal(angle), mirror, 0) : null
    const r = run({ angle, mirror, dir: k % 3 ? 1 : -1, start, ref }); n++
    const cel = r.said ? r.said.filter(s => s.clip.startsWith('inc')).length : 99
    celMax = Math.max(celMax, cel)
    const okk = !r.fail && r.shotAt != null && cel <= 8 && Math.abs(r.err.x) <= 1.6 && Math.abs(r.err.size) <= 1.6 && r.frame
    if (!okk) { f++; bad.push(`${angle} ${mirror ? "frontal" : "traseira"} #${k}: ${r.fail ?? `foto ${r.shotAt} cel×${cel} x ${r.err.x.toFixed(1)} tam ${r.err.size.toFixed(1)} quadro ${r.frame} | ${r.said.map(s => s.clip).join(' ')}`}`) }
  }
  ok('celular inclinado (pia): foto sai, corpo inteiro, foto nunca cortada; inclinar além de 2× só com corpo cortado', f === 0, `${n - f}/${n}, máx ${celMax}× | ${bad.slice(0, 3).join(' || ')}`)
  f = 0; n = 0; bad.length = 0
  for (const mirror of [true, false]) for (let k = 0; k < 12; k++) {
    const start = { X: (rnd() - 0.5) * 0.8, Z: 1.1 + rnd() * 1.6, Hc: 0.75 + rnd() * 0.5, hard: true }
    const ref = k % 2 ? render(ideal('costas'), mirror, 0) : null
    const r = run({ angle: 'costas', mirror, start, ref }); n++
    const turns = r.said ? r.said.filter(s => s.clip === 'vcos').length : 99
    turnMax = Math.max(turnMax, turns)
    const okk = !r.fail && r.shotAt != null && turns <= 2 && Math.abs(r.err.x) <= 1.6 && Math.abs(r.err.size) <= 1.6 && r.frame
    if (!okk) { f++; bad.push(`${mirror ? 'frontal' : 'traseira'} #${k}: ${r.fail ?? `foto ${r.shotAt} vcos×${turns} x ${r.err.x.toFixed(1)} tam ${r.err.size.toFixed(1)} | ${r.said.map(s => s.clip).join(' ')}`}`) }
  }
  ok('costas com esqueleto ruim: foto sai e "vire de costas" no máx. 2×', f === 0, `${n - f}/${n}, máx ${turnMax}× | ${bad.slice(0, 3).join(' || ')}`)
  f = 0; n = 0; bad.length = 0
  for (const angle of ['frente', 'lado', 'costas']) for (let k = 0; k < 4; k++) {
    const P = ideal(angle); P.X = 0.25
    const r = run({ angle, mirror: true, start: P, ref: render(ideal(angle), true, 0), sway: true }); n++
    if (r.fail || r.shotAt == null || r.movingAtShot) { f++; blur++; bad.push(`${angle} #${k}: ${r.fail ?? `foto ${r.shotAt} balançando=${r.movingAtShot} | ${r.said.map(s => s.clip).join(' ')}`}`) }
  }
  ok('balançando na contagem: espera parar e só então tira (sem foto tremida)', f === 0, `${n - f}/${n} | ${bad.slice(0, 3).join(' || ')}`)
}
// já no lugar: não fala correção nenhuma, só "perfeito, 3-2-1"
{
  const P = ideal('costas')
  const g = new Guide('costas', render(P, false, 0), false, DUR, 0)
  const said = []; let shot = null
  for (let t = 0; t < 15000 && shot == null; t += 90) { const o = g.feed(render(P, false), t); if (o.say) said.push(o.say); if (o.shoot) shot = t }
  ok('já no lugar: só "perfeito", 3, 2, 1 e foto', said.join(' ') === 'perf n3 n2 n1' && shot != null, said.join(' ') + ` | foto ${shot}`)
}
// se mexeu na contagem: cancela, avisa e NÃO tira foto torta
{
  const P = ideal('frente')
  const g = new Guide('frente', render(P, true, 0), true, DUR, 0)
  const said = []; let shot = null, moved = false
  for (let t = 0; t < 6000 && shot == null; t += 90) {
    if (!moved && said.includes('n3')) { P.X += 0.35; moved = true } // deu um passo no meio da contagem
    const o = g.feed(render(P, true), t); if (o.say) said.push(o.say); if (o.shoot) shot = t
  }
  ok('mexeu na contagem: cancela e avisa', moved && shot == null && said.includes('mexeu'), said.join(' '))
}
// ninguém na frente: pede pra aparecer, sem ficar repetindo sem parar
{
  const g = new Guide('frente', null, true, DUR, 0)
  const said = []
  for (let t = 0; t < 20000; t += 90) { const o = g.feed(null, t); if (o.say) said.push(o.say) }
  ok('ninguém na frente: "não estou te vendo" com calma', said.length >= 2 && said.length <= 6 && said.every(s => s === 'nvej'), said.join(' '))
}
// de costas com o detector "vendo rosto" forte o tempo todo (aconteceu no celular real): não pode travar em "vire de costas"
{
  const P = { X: 0.3, Z: 2, Hc: 1, ori: 'costas', dir: 1 }
  const g = new Guide('costas', null, false, DUR, 0)
  const said = []; let shot = null, pend = null
  for (let t = 0; t < 45000 && shot == null; t += 90) {
    if (pend && t >= pend.at) { obey(P, pend.clip, g); pend = null }
    const pose = render(P, false); for (const i of [0, 2, 5]) pose[i][2] = 0.97 // rosto inventado
    const o = g.feed(pose, t)
    if (o.say) { said.push(o.say); pend = { at: t + (DUR[o.say] ?? 1.2) * 1000 + 500, clip: o.say } }
    if (o.shoot) shot = t
  }
  ok('de costas com rosto inventado: pede pra virar no máx. 2× e tira a foto', shot != null && said.filter(c => c === 'vcos').length <= 2, said.join(' '))
}
// feedback 30/nov: já de costas e ela pediu "vire de costas" de novo. Com o aviso da troca, não pode repetir.
{
  const P = { ...ideal('costas'), X: 0.2, hard: true }
  const g = new Guide('costas', null, true, DUR, 0, 'vcos')
  const said = []; let shot = null, pend = null
  for (let t = 0; t < 40000 && shot == null; t += 90) {
    if (pend && t >= pend.at) { obey(P, pend.clip, g); pend = null }
    const pose = render(P, true); for (const i of [0, 2, 5]) pose[i][2] = 0.97 // rosto inventado o tempo todo
    const o = g.feed(pose, t)
    if (o.say) { said.push(o.say); if (o.say !== 'vcos') pend = { at: t + (DUR[o.say] ?? 1.2) * 1000 + 500, clip: o.say } }
    if (o.shoot) shot = t
  }
  ok('já de costas depois do aviso: "vire de costas" 1× só (o aviso) e tira a foto', shot != null && said.filter(c => c === 'vcos').length === 1, said.join(' '))
}
// molde ruim (foto de rosto colado) não vira alvo
{
  const close = render({ X: 0, Z: 0.45, Hc: 1.5, ori: 'frente', dir: 1 }, true, 0)
  ok('foto ruim de referência é ignorada', target(close).ref === false)
  ok('tolerância com molde é apertada', tol(true).x <= 0.05 && tol(true).size <= Math.log(1.12))
}

console.log(res.join('\n'))
process.exit(res.some(r => r.startsWith('FALHA')) ? 1 : 0)
