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
const project = (P, X, Y, Z) => [0.5 + (X / Z) / (2 * 0.75 * TV), 0.5 + ((P.Hc - Y) / Z) / (2 * TV)]
// pessoa: X, Z (distância), Hc (altura do celular), ori ('frente'|'lado'|'costas'), dir (+1/-1: pra onde aponta na foto de lado, em X)
function render(P, mirror, noise = 0.006) {
  const pose = Array.from({ length: 33 }, () => [0.5, 0.5, 0])
  const sw = P.ori === 'lado' ? 0.05 : 0.2, hw = P.ori === 'lado' ? 0.04 : 0.15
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
    if (+i <= 5) v = !inside ? 0.1 : P.ori === 'frente' ? 0.99 : P.ori === 'lado' ? 0.9 : 0.2 + rnd() * 0.55 // de costas o detector às vezes "vê" rosto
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
  return { x: ((s[0] + h[0]) / 2 - 0.5) / g.T.x, size: Math.log(torso / g.tgt.torso) / g.T.size, y: (s[1] - g.tgt.sy) / g.T.y }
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
  if (clip === 'celc') P.Hc += 0.1 * k
  if (clip === 'celb') P.Hc -= 0.1 * k
  if (['vfre', 'vlad', 'vcos'].includes(clip)) P.ori = g.angle
  if (clip === 'nvej') { P.X *= 0.3 * k; P.Z = Math.max(P.Z, 1.3) } // entra na frente do celular
  P.Z = Math.max(0.5, P.Z)
}

const res = []
const ok = (n, c, i = '') => res.push(`${c ? 'OK  ' : 'FALHA'} ${n} ${i}`)

if (existsSync('public/voz/dur.json')) {
  const miss = Object.keys(TEXT).filter(k => !(k in DUR))
  ok('todas as falas têm áudio', !miss.length, miss.join(','))
}

function run({ angle, mirror, dir = 1, start, ref = null, wrongOri = false, maxT = 45000 }) {
  const P = { ...start, ori: wrongOri ? (angle === 'frente' ? 'costas' : 'frente') : angle, dir }
  const g = new Guide(angle, ref, mirror, DUR, 0)
  const said = []
  let pend = null, shotAt = null, flips = 0, good = 0, bad = 0
  for (let t = 0; t < maxT; t += 90) { // ~11 quadros por segundo, igual ao app
    if (pend && t >= pend.at) {
      const before = truth(P, g)
      obey(P, pend.clip, g)
      const after = truth(P, g)
      const ax = /^(dir|esq|fre|tra)/.test(pend.clip) ? 'x' : /^(per|lon)/.test(pend.clip) ? 'size' : /^cel/.test(pend.clip) ? 'y' : null
      if (ax) { if (Math.abs(after[ax]) < Math.abs(before[ax])) good++; else bad++ }
      pend = null
    }
    const o = g.feed(render(P, mirror), t)
    if (o.say) {
      const prev = said[said.length - 1]
      if (prev && t < prev.end - 1) return { fail: `fala em cima da outra: ${prev.clip} → ${o.say} em ${t} ms` }
      said.push({ t, clip: o.say, end: t + (DUR[o.say] ?? 1.2) * 1000, dbg: `${o.say}{${g.streak.key}/${g.streak.n}/${g.streak.e0.toFixed(1)} x${(g.lastX / g.T.x).toFixed(1)} ${g.miss >= 8 ? 'SUMIU' : ''} ${P.ori}}` })
      if (!['perf', 'n3', 'n2', 'n1', 'mexeu', 'foto', 'quase'].includes(o.say)) pend = { at: t + (DUR[o.say] ?? 1.2) * 1000 + 500, clip: o.say }
      const p2 = said[said.length - 2]
      if (p2 && ((p2.clip.startsWith('dir') && o.say.startsWith('esq')) || (p2.clip.startsWith('esq') && o.say.startsWith('dir')) || (p2.clip.startsWith('fre') && o.say.startsWith('tra')) || (p2.clip.startsWith('tra') && o.say.startsWith('fre')))) flips++
    }
    if (o.shoot) { shotAt = t; break }
  }
  return { shotAt, said, err: truth(P, g), good, bad, flips }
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

let fails = 0
const times = []
for (const c of CASES) {
  const start = { X: (rnd() - 0.5) * 1.2, Z: 0.9 + rnd() * 2.4, Hc: 0.75 + rnd() * 0.5 }
  const ref = c.withRef ? render(ideal(c.angle, c.dir), c.mirror, 0) : null
  const r = run({ angle: c.angle, mirror: c.mirror, dir: c.dir, start, ref, wrongOri: c.k === 0, maxT: c.k === 0 ? 60000 : 45000 })
  const name = `${c.angle}${c.angle === 'lado' ? (c.dir > 0 ? '→' : '←') : ''} ${c.mirror ? 'frontal' : 'traseira'} ${c.withRef ? 'c/ molde' : '1ª vez'} #${c.k}`
  if (r.fail) { ok(name, false, r.fail); fails++; continue }
  const inTol = r.shotAt != null && Math.abs(r.err.x) <= 1.6 && Math.abs(r.err.size) <= 1.6 && Math.abs(r.err.y) <= 1.6
  const dirOk = r.bad <= Math.max(c.k === 0 ? 3 : 2, r.good * 0.15) // #0 começa virado errado; de lado sem ver nariz/pé a guia chuta e se corrige: até 2
  if (!inTol || !dirOk || r.flips > 2) {
    fails++
    if (process.env.DBG) console.log(name, r.said.map(s => s.dbg).join(' '))
    ok(name, false, `foto ${r.shotAt ?? 'NÃO SAIU'} ms | erro x ${r.err.x.toFixed(1)} tam ${r.err.size.toFixed(1)} alt ${r.err.y.toFixed(1)} | ordens certas ${r.good} erradas ${r.bad} vai-e-volta ${r.flips} | ${r.said.map(s => s.clip).join(' ')}`)
  } else times.push(r.shotAt)
}
ok(`${CASES.length} sessões simuladas chegam no alvo e a foto sai`, fails === 0, `${CASES.length - fails}/${CASES.length}`)
times.sort((a, b) => a - b)
if (times.length) ok('tempo até a foto (mediana / pior)', times[Math.floor(times.length / 2)] < 25000 && times[times.length - 1] < 60000, `${(times[Math.floor(times.length / 2)] / 1000).toFixed(1)} s / ${(times[times.length - 1] / 1000).toFixed(1)} s`)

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
// molde ruim (foto de rosto colado) não vira alvo
{
  const close = render({ X: 0, Z: 0.45, Hc: 1.5, ori: 'frente', dir: 1 }, true, 0)
  ok('foto ruim de referência é ignorada', target(close).ref === false)
  ok('tolerância com molde é apertada', tol(true).x <= 0.05 && tol(true).size <= Math.log(1.12))
}

console.log(res.join('\n'))
process.exit(res.some(r => r.startsWith('FALHA')) ? 1 : 0)
