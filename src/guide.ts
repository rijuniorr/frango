// Guia por voz do check-in (frente, lado, costas). Parte PURA: recebe a pose de cada quadro e o relógio,
// devolve o que falar e quando tirar a foto. Testada em malha fechada em qa/guia.sim.mjs (pessoa simulada obedecendo a voz).
// Pose em coordenadas do recorte 3:4 como a pessoa VÊ na tela (câmera da frente já espelhada).
import type { Pose, Ang } from './pose.ts'

// mesmo texto de tools/voz.py (o teste confere)
export const TEXT = {
  dir1: 'Um passo para a sua direita.', dir2: 'Vá mais para a sua direita.', dirp: 'Só um pouquinho para a direita.',
  esq1: 'Um passo para a sua esquerda.', esq2: 'Vá mais para a sua esquerda.', esqp: 'Só um pouquinho para a esquerda.',
  fre1: 'Dê um passo para a frente.', fre2: 'Mais para a frente.', frep: 'Só um pouquinho para a frente.',
  tra1: 'Dê um passo para trás.', tra2: 'Mais para trás.', trap: 'Só um pouquinho para trás.',
  per1: 'Chegue mais perto do celular.', per2: 'Aproxime-se mais.', perp: 'Só um pouquinho mais perto.',
  lon1: 'Afaste-se do celular.', lon2: 'Afaste-se mais.', lonp: 'Só um pouquinho mais longe.',
  incc: 'Incline o celular um pouco para cima.', incb: 'Incline o celular um pouco para baixo.',
  vfre: 'Fique de frente para o celular.', vlad: 'Agora, fique de lado.', vcos: 'Agora, vire de costas.',
  nvej: 'Não estou te vendo. Fique na frente do celular.',
  quase: 'Quase lá.', perf: 'Perfeito! Fique parado.', mexeu: 'Opa, você se mexeu.',
  n3: 'Três.', n2: 'Dois.', n1: 'Um.', foto: 'Foto tirada!',
  ini: 'Vamos lá! Primeiro, de frente para o celular.',
  livre: 'Agora, a pose livre. Dez segundos. Faça a pose que quiser!',
  fim: 'Pronto! Todas as fotos tiradas.',
} as const
export type Clip = keyof typeof TEXT
export const turnClip = (a: Ang): Clip => (a === 'frente' ? 'vfre' : a === 'lado' ? 'vlad' : 'vcos')

const W = 3, H = 4
const SH = [11, 12], HIP = [23, 24]
const vis = (p: Pose, i: number, t = 0.4) => !!p[i] && p[i][2] > t
const mid = (p: Pose, ix: number[]) => [(p[ix[0]][0] + p[ix[1]][0]) / 2, (p[ix[0]][1] + p[ix[1]][1]) / 2]
const torsoOf = (p: Pose) => { const s = mid(p, SH), h = mid(p, HIP); return Math.hypot((s[0] - h[0]) * W, (s[1] - h[1]) * H) }

// alvo padrão (1ª foto): centro, ombro a 27% do topo, quadril a 56% (corpo inteiro cabe com folga)
export const DEF = { torso: Math.hypot(0, (0.56 - 0.27) * H), sy: 0.27 }
// referência = 1ª foto desse ângulo, se ela for boa (foto de rosto colado ou cortada não vira molde)
export function target(ref: Pose | null) {
  if (ref && [...SH, ...HIP].every(i => vis(ref, i))) {
    const t = torsoOf(ref), sy = mid(ref, SH)[1]
    if (Math.abs(Math.log(t / DEF.torso)) < Math.log(1.35) && Math.abs(sy - DEF.sy) < 0.12) return { torso: t, sy, ref: true }
  }
  return { ...DEF, ref: false }
}
// tolerância: com molde, apertado (semana a semana igual); sem molde, um pouco mais solto
export const tol = (hasRef: boolean) => (hasRef ? { x: 0.05, size: Math.log(1.12) } : { x: 0.06, size: Math.log(1.2) })
// enquadramento: cabeça inteira dentro, ombro até 45% da altura da tela e quadril até 85% (coxa aparece). Fora disso pede pra inclinar o celular.
// topo da cabeça ≈ ombro − 0,6 tronco (vale perto ou longe). cut* = cortado de verdade (foto estragada)
export const FRAME = { top: 0.05, syMax: 0.43, hyMax: 0.83, step: 0.04, cutTop: 0.025, cutSyMax: 0.45, cutHy: 0.85 } // + folga de 2% contra tremida (ver M)
export const headTop = (sy: number, hy: number) => sy - 0.6 * (hy - sy)

type Issue = { k: 'nvej' | 'turn' | 'size' | 'x' | 'y'; e: number; lost?: boolean } // e = erro em "tolerâncias" (com sinal)
export type Out = { say?: Clip; shoot?: boolean; hint: string; score: number; ok: boolean; on: number }

// pra onde a pessoa aponta na foto de lado, em coordenadas da CÂMERA (+1 = direita da imagem crua)
function faceRaw(p: Pose, mirror: boolean): number {
  const raw = (x: number) => (mirror ? 1 - x : x)
  const sx = raw(mid(p, SH)[0])
  let v = 0
  const sig = (d: number, min: number) => (Math.abs(d) > min ? Math.sign(d) : 0) // diferença pequena = tremida, não conta
  if (vis(p, 0, 0.5)) v += sig(raw(p[0][0]) - sx, 0.025) * 2 // nariz na frente do ombro
  for (const [toe, heel] of [[31, 29], [32, 30]]) if (vis(p, toe, 0.5) && vis(p, heel, 0.5)) v += sig(raw(p[toe][0]) - raw(p[heel][0]), 0.015) // ponta do pé
  return Math.sign(v)
}

export const GAP = { move: 1100, small: 750, turn: 2500 } // espera DEPOIS da fala (tempo de se mexer)
const REPEAT = 3500 // mesma frase só de novo depois disso
const REPEAT_CEL = 6000 // "incline o celular" de novo (depois do 2º): com calma
const STABLE = 3 //    quadros seguidos com o mesmo problema antes de falar (não fala no tremido)
const OK_IN = 1, OK_OUT = 1.6 // histerese: entra no alvo com 1 tolerância, só sai com 1,6
// até quantas tolerâncias vale "só um pouquinho" (1 passo inteiro anda ~6 tolerâncias no lado e ~2 na distância)
const SMALL = { x: 3.2, size: 2.2, y: 99, nvej: 0, turn: 0 }
const MAX_TURN = 2 // "vire de costas" no máx. 2× por foto (contando o aviso da troca). Depois confia: a pessoa ouviu.
const MAX_CEL = 2 //  "incline o celular" no máx. 2× por foto
const STILL = 0.035, STILL_WAIT = 2000 // no "um": se ainda está se mexendo, espera até 2 s parar (foto sem tremido)

// frente / costas / lado com zona de dúvida (o detector "inventa" rosto nas costas: só é frente com rosto MUITO claro)
type Face = Ang | '?' | null // '?' = rosto meio visível (nem claro nem sumido); null = rosto fora do quadro
function facing(p: Pose, angle: Ang): Face {
  const s = mid(p, SH), h = mid(p, HIP)
  const torso = Math.hypot((s[0] - h[0]) * W, (s[1] - h[1]) * H)
  if (Math.abs(p[SH[0]][0] - p[SH[1]][0]) * W / torso < (angle === 'costas' ? 0.3 : 0.5)) return 'lado'
  const n = p[0]
  if (headTop(s[1], h[1]) < FRAME.cutTop - 0.03 || !n || n[0] < 0.03 || n[0] > 0.97 || n[1] < 0.02) return null // rosto fora do quadro: não dá pra saber se é frente ou costas
  const face = Math.max(p[0]?.[2] ?? 0, p[2]?.[2] ?? 0, p[5]?.[2] ?? 0)
  return face > 0.9 ? 'frente' : face < 0.5 ? 'costas' : '?'
}

export class Guide {
  angle: Ang; mirror: boolean; tgt: ReturnType<typeof target>; T: ReturnType<typeof tol>; dur: Record<string, number>
  sm: { x: number; s: number; sy: number; hy: number } | null = null
  vel = 0; cs: number[] | null = null; moves: number[] = [] // movimento: maior deslocamento por quadro no último ~0,5 s (em troncos)
  cels = 0; shootBy = 0; now = 0
  lastX = 0 // onde a pessoa estava quando sumiu (pra mandar voltar pro lado certo)
  votes: Face[] = []
  miss = 0; okN = 0; badN = 0
  phase: 'aim' | 'count' | 'done' = 'aim'
  t0 = 0 // início da contagem (fala "perfeito")
  sched: { at: number; say?: Clip; shoot?: boolean; gap?: number }[] = []
  busy = 0; next = 0 // fim da fala atual; quando pode a próxima correção
  pend = { key: '', n: 0 }
  last: { key: string; t: number; e: number } | null = null
  turns = 0 // quantas vezes já pediu pra virar
  streak = { key: '', n: 0, e0: 0, seen: false } // ordens seguidas pro mesmo lado
  dirSure = false // viu nariz/pé de verdade (senão lastDir é chute)
  lastDir = 0 // pra onde a pessoa aponta na foto de lado (lembra se perder o nariz)
  log: { t: number; clip: Clip }[] = []

  constructor(angle: Ang, ref: Pose | null, mirror: boolean, dur: Record<string, number>, now = 0, intro?: Clip) {
    this.angle = angle; this.mirror = mirror; this.dur = dur
    this.tgt = target(ref); this.T = tol(this.tgt.ref)
    if (intro) { this.sched.push({ at: now, say: intro, gap: GAP.turn }); this.turns = 1 } // "Agora, fique de lado." e espera virar (conta como 1 pedido)
  }
  len(c: Clip) { return (this.dur[c] ?? 1.2) * 1000 }

  // fala SÓ se não tem ninguém falando; devolve se falou
  ext = () => 0 // fala de fora da guia tocando até quando ("Foto tirada!", apresentação)
  private talk(c: Clip, now: number, gap: number, o: Out) {
    this.busy = Math.max(this.busy, this.ext())
    if (now < this.busy) return false
    this.busy = now + this.len(c); this.next = this.busy + gap
    this.log.push({ t: now, clip: c }); o.say = c
    return true
  }

  feed(p: Pose | null, now: number): Out {
    const o: Out = { hint: '', score: 0, ok: false, on: 0 }
    // fila (intro, contagem): sai na hora marcada, nunca em cima de outra fala
    this.busy = Math.max(this.busy, this.ext())
    while (this.sched.length && this.sched[0].at <= now && now >= this.busy) {
      const x = this.sched.shift()!
      if (x.say) this.talk(x.say, now, x.gap ?? 0, o)
      if (x.shoot) {
        this.shootBy ||= now + STILL_WAIT
        if (this.vel > STILL && now < this.shootBy) { this.sched.unshift({ ...x, at: now + 90 }); break } // ainda balançando: espera
        if (this.vel > STILL) { this.cancel(now, o); return o } // não parou: recomeça
        o.shoot = true; this.phase = 'done'
      }
      if (o.say || o.shoot) break
    }
    if (this.phase === 'done') return { ...o, hint: 'Foto tirada', ok: true, score: 100, on: 1 }

    this.now = now
    let issues = this.read(p) // null = não deu pra ver direito nesse quadro (não aprova, não fala)
    const lim = this.phase === 'count' ? OK_OUT : OK_IN
    // na contagem não reavalia frente/costas/lado (o esqueleto de costas pisca "lado" e cancelava a foto à toa;
    // virar de verdade em 4 s mexe a posição e isso já cancela)
    if (issues && this.phase === 'count') issues = issues.filter(i => i.k !== 'turn')
    const worst = issues ? Math.max(0, ...issues.map(i => Math.abs(i.e))) : 99
    const ok = !!issues && !issues.some(i => i.k === 'nvej' || i.k === 'turn') && worst <= lim
    const top = issues?.find(i => Math.abs(i.e) > lim)
    o.score = ok ? 100 : !issues || top?.k === 'nvej' ? 0 : Math.round(100 * Math.max(0.05, 1 - worst / 6))
    o.hint = !issues ? 'Procurando você…' : top ? TEXT[this.clipFor(top, 1)] : 'Isso! Fique parado'

    if (this.phase === 'count') {
      if (ok) { this.badN = 0; o.ok = true; o.on = Math.min(1, (now - this.t0) / (this.len('perf') + 3150)); return o }
      if (++this.badN < 3) { o.ok = true; return o } // 1–2 quadros tortos não cancelam
      this.cancel(now, o) // saiu do alvo: cancela a contagem e avisa
      return o
    }
    if (ok) {
      if (++this.okN >= 3 && now >= this.busy && now >= this.next) { // espera a pessoa terminar de obedecer a última ordem
        // no alvo: "Perfeito! Fique parado." → 3, 2, 1 → foto
        this.phase = 'count'; this.t0 = now; this.badN = 0
        this.talk('perf', now, 0, o)
        const s = this.busy + 250
        this.sched = [{ at: s, say: 'n3' }, { at: s + 1000, say: 'n2' }, { at: s + 2000, say: 'n1' }, { at: s + 2900, shoot: true }]
      }
      o.ok = true
      return o
    }
    this.okN = 0
    if (!top) return o
    const key = top.k + Math.sign(top.e)
    this.pend = this.pend.key === key ? { key, n: this.pend.n + 1 } : { key, n: 1 }
    if (this.pend.n < (top.k === 'y' ? STABLE * 2 : STABLE) || now < this.next || now < this.busy) return o // celular: meio segundo de certeza
    const same = this.last && this.last.key === key
    if (same && now - this.last!.t < (top.k === 'y' && this.cels >= MAX_CEL ? REPEAT_CEL : REPEAT)) return o
    // passou do ponto (a última ordem foi pro lado oposto do mesmo eixo): agora só "um pouquinho"
    const over = !!this.last && this.last.key !== key && this.last.key.replace(/-?1$/, '') === top.k
    const e = Math.abs(top.e)
    // rede de segurança: 2 ordens pro mesmo lado e não melhorou = a pessoa está virada errado → manda virar
    this.streak = this.streak.key === key ? this.streak : { key, n: 0, e0: e, seen: !top.lost }
    if (top.k === 'x' && (top.lost ? this.streak.n >= (this.streak.seen ? 1 : 3) : this.streak.n >= 2 && e >= this.streak.e0 * 0.9)) { // mandei pro centro e ela SUMIU por esse lado: foi pro lado errado
      this.streak = { key: '', n: 0, e0: 0, seen: false }
      // de lado sem ver nariz/pé: o chute de "frente/trás" estava invertido → inverte e segue
      if (this.angle === 'lado' && !this.dirSure) { this.lastDir = -(this.lastDir || 1); this.last = null }
      else if (this.turns < MAX_TURN) { this.votes = []; if (this.talk(turnClip(this.angle), now, GAP.turn, o)) { this.last = null; this.turns++ } return o }
    }
    const v: 0 | 1 | 2 = over || e <= SMALL[top.k] ? 0 : same && this.last && e > 0.7 * this.last.e ? 2 : 1
    const c = this.clipFor(top, v)
    const gap = top.k === 'nvej' || top.k === 'turn' ? GAP.turn : v ? GAP.move : GAP.small
    if (this.talk(c, now, gap, o)) { this.last = { key, t: now, e }; this.streak.n++; if (top.k === 'turn') this.turns++; if (top.k === 'y') this.cels++ }
    return o
  }

  private cancel(now: number, o: Out) {
    this.phase = 'aim'; this.sched = []; this.okN = 0; this.badN = 0; this.pend = { key: '', n: 0 }; this.shootBy = 0
    if (!this.talk('mexeu', now, GAP.small, o)) this.sched.push({ at: this.busy, say: 'mexeu' })
  }

  // problemas em ordem de prioridade (o 1º que passar da tolerância é o que se fala)
  read(p: Pose | null): Issue[] | null {
    const seen = p && vis(p, SH[0]) && vis(p, SH[1])
    // ombro sumiu mas o quadril aparece: se o ombro saiu POR CIMA = cabeça cortada (inclinar); se saiu PELO LADO = pessoa na beirada (ir pro meio)
    if (!seen && p && vis(p, HIP[0]) && vis(p, HIP[1]) && mid(p, HIP)[1] < 0.9) {
      const out = SH.find(i => !vis(p, i))!
      const hx = mid(p, HIP)[0] - 0.5
      if (p[out][1] < 0.03 && p[out][0] > 0 && p[out][0] < 1) { this.miss = 0; this.cs = null; this.moves = []; return [{ k: 'y', e: -3 }] }
      else if (Math.abs(hx) > 0.15) { this.miss = 0; this.cs = null; this.moves = []; this.lastX = hx; return [{ k: 'x', e: hx / this.T.x }] }
    }
    if (!seen) {
      if (++this.miss < 8) return null // sumiu por pouco tempo: espera
      this.sm = null; this.cs = null; this.moves = []
      // saiu pela lateral: manda voltar pro lado de onde sumiu
      const recent = !!this.last && this.last.key.startsWith('x') && this.now - this.last.t < 5000 && Math.abs(this.lastX / this.T.x) > 1
      return Math.abs(this.lastX) > 0.25 || recent ? [{ k: 'x', e: this.lastX / this.T.x, lost: true }] : [{ k: 'nvej', e: 9 }]
    }
    this.miss = 0
    // ombro aparece e quadril não (ou cortado embaixo): perto demais
    if (!vis(p, HIP[0]) || !vis(p, HIP[1]) || mid(p, HIP)[1] > 0.98) { this.sm = null; return [{ k: 'size', e: 9 }] }
    this.votes.push(facing(p, this.angle)); if (this.votes.length > 7) this.votes.shift()
    if (this.votes.length < 5) return null // meio segundo olhando antes da 1ª ordem (precisa saber pra onde a pessoa está virada)
    const n = (a: Face) => this.votes.filter(x => x === a).length
    // virado errado só com certeza (maioria dos últimos 7 quadros)
    // frente: rosto claro na maioria; lado: ombro fino na maioria; costas: tudo menos rosto claro / lado (o detector às vezes "vê" rosto nas costas)
    const known = this.votes.length - n(null)
    // de costas, se já pediu 2× pra virar e o detector continua "vendo rosto", é rosto inventado: ignora
    // frente: rosto CLARO na maioria (meio visível conta contra)
    const wrong = this.turns < MAX_TURN && known >= (this.angle === 'frente' ? 3 : 4) && (this.angle === 'frente' ? n('frente') * 2 < known : this.angle === 'lado' ? n('lado') * 2 < known : (n('frente') >= 4 && this.turns === 0) || n('lado') >= 4) // costas: "rosto" só conta se ninguém pediu pra virar ainda (o detector inventa rosto nas costas)
    if (this.angle === 'lado' && this.votes[this.votes.length - 1] === 'lado') { const f = faceRaw(p, this.mirror); if (f) { this.lastDir = f; this.dirSure = true } } // só lê o lado com a pessoa de perfil
    const s = mid(p, SH), h = mid(p, HIP)
    const tor = torsoOf(p)
    const m = { x: (s[0] + h[0]) / 2 - 0.5, s: Math.log(tor / this.tgt.torso), sy: s[1], hy: h[1] }
    // movimento: centro do tronco (levemente suavizado contra a tremida), deslocamento por quadro; vale o MAIOR dos últimos 6
    // (a média "zera" quando o balanço inverte o sentido e a foto saía tremida bem nessa hora)
    const c = [(s[0] + h[0]) / 2 * W, (s[1] + h[1]) / 2 * H], pc = this.cs
    this.cs = pc ? [pc[0] + (c[0] - pc[0]) * 0.5, pc[1] + (c[1] - pc[1]) * 0.5] : c
    if (pc) { this.moves.push(Math.hypot(this.cs[0] - pc[0], this.cs[1] - pc[1]) / tor); if (this.moves.length > 6) this.moves.shift() }
    this.vel = Math.max(0, ...this.moves)
    const a = this.angle === 'costas' ? 0.3 : 0.4 // suaviza a tremida do detector (de costas ele treme mais)
    const sm = this.sm
    this.sm = sm ? { x: sm.x + (m.x - sm.x) * a, s: sm.s + (m.s - sm.s) * a, sy: sm.sy + (m.sy - sm.sy) * a, hy: sm.hy + (m.hy - sm.hy) * a } : m
    this.lastX = this.sm.x
    const out: Issue[] = []
    if (wrong) out.push({ k: 'turn', e: 9 })
    // altura: só se o corpo estiver saindo do quadro (cabeça em cima / coxa embaixo), e no máx. 2 pedidos
    const F = FRAME, { sy, hy } = this.sm
    const top = headTop(sy, hy)
    // só conta se passar do limite com folga (2% da tela): no limite é tremida, não corte
    const M = this.phase === 'count' ? F.step * 0.6 : F.step / 2 // histerese: na contagem só cancela se cortar BEM (senão a tremida na linha fica recomeçando)
    // (vale 2+: corte é corte — nem a folga da contagem deixa passar)
    const fy = (lo: number, hi: number, hhi: number) => (top < lo - M ? -(2 + (lo - M - top) / F.step) : sy > hi + M || hy > hhi + M ? 2 + Math.max(sy - hi - M, hy - hhi - M) / F.step : 0)
    // até 2 pedidos com folga normal; depois só se a cabeça/coxa estiver CORTADA de verdade (aí não tira foto estragada: 3º pedido)
    const ey = this.cels < MAX_CEL ? fy(F.top, F.syMax, F.hyMax) : fy(F.cutTop, F.cutSyMax, F.cutHy) // depois de 2: só se cortado de verdade (foto cortada nunca sai)
    out.push({ k: 'size', e: this.sm.s / this.T.size }, { k: 'x', e: this.sm.x / this.T.x }, { k: 'y', e: ey })
    return out
  }

  // problema → frase, do ponto de vista da PESSOA. v: 0 = "só um pouquinho", 1 = normal, 2 = "mais"
  clipFor(i: Issue, v: 0 | 1 | 2): Clip {
    const suf = v === 0 ? 'p' : v === 2 ? '2' : '1'
    if (i.k === 'nvej') return 'nvej'
    if (i.k === 'turn') return turnClip(this.angle)
    if (i.k === 'size') return ((i.e > 0 ? 'lon' : 'per') + suf) as Clip // maior que o alvo = perto demais
    if (i.k === 'y') return i.e > 0 ? 'incb' : 'incc' // corpo baixo demais na tela (coxa cortada) = inclinar pra baixo; cabeça cortada = pra cima
    // lado: precisa ir pro lado oposto de onde está NA IMAGEM DA CÂMERA (tela espelhada na câmera da frente)
    const need = -Math.sign(this.mirror ? -i.e : i.e) // +1 = ir pra direita da imagem crua
    let w: 'dir' | 'esq' | 'fre' | 'tra'
    if (this.angle === 'lado') w = need === (this.lastDir || 1) ? 'fre' : 'tra'
    else if (this.angle === 'costas') w = need > 0 ? 'dir' : 'esq' // de costas: a direita dela = direita da câmera
    else w = need < 0 ? 'dir' : 'esq' //                                de frente: a direita dela = esquerda da câmera
    return (w + suf) as Clip
  }
}
