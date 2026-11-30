// Ponta a ponta da guia por voz NO APP: abre o check-in como no celular, uma pessoa virtual (mesmo mundo do
// qa/guia.sim.mjs) "escuta" as falas que o app toca e obedece. Confere: as 4 fotos saem sozinhas, cada fala
// tocou de verdade (áudio decodificado), nenhuma fala por cima da outra, ordem certa.
// Uso: vite na 5182 + `node qa/guia.e2e.mjs`
import { chromium, webkit } from 'playwright'

const world = () => {
  try { localStorage.setItem('frango.install.later', '9999999999999'); localStorage.setItem('frango.dicas3', '1') } catch { /* about:blank */ }
  let seed = 3
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd())
  const TV = Math.tan(30 * Math.PI / 180)
  // começa fora do lugar: 45 cm pro lado, longe, celular baixo
  const P = window.__P = { X: 0.45, Z: 2.6, Hc: 0.85, ori: 'frente', dir: -1, pitch: 0.12 } // celular apoiado inclinado
  const project = (X, Y, Z) => [0.5 + (X / Z) / (2 * 0.75 * TV), 0.5 + Math.tan(Math.atan2(P.Hc - Y, Z) + (P.pitch ?? 0)) / (2 * TV)]
  window.__fakePose = () => {
    const pose = Array.from({ length: 33 }, () => [0.5, 0.5, 0])
    const hard = P.ori === 'costas', nz = hard ? 0.012 : 0.006 // de costas: esqueleto ruim como no celular do Ricardo
    const sw = P.ori === 'lado' ? 0.05 : hard ? 0.07 + rnd() * 0.15 : 0.2, hw = P.ori === 'lado' ? 0.04 : 0.15
    const fwd = P.ori === 'lado' ? P.dir : 0, r = P.ori === 'frente' ? -1 : 1
    const pts = { 0: [fwd * 0.1, 1.62], 2: [fwd * 0.08 - r * 0.03, 1.66], 5: [fwd * 0.08 + r * 0.03, 1.66], 11: [-r * sw, 1.45], 12: [r * sw, 1.45], 23: [-r * hw, 0.95], 24: [r * hw, 0.95], 25: [-r * hw, 0.5], 26: [r * hw, 0.5], 27: [-r * hw, 0.08], 28: [r * hw, 0.08], 29: [-r * hw - fwd * 0.05, 0.03], 30: [r * hw - fwd * 0.05, 0.03], 31: [-r * hw + fwd * 0.15, 0.03], 32: [r * hw + fwd * 0.15, 0.03] }
    for (const [i, [dx, y]] of Object.entries(pts)) {
      let [x, yy] = project(P.X + dx, y, P.Z); x += gauss() * nz; yy += gauss() * nz
      const inside = x > -0.02 && x < 1.02 && yy > -0.02 && yy < 1.02
      let v = inside ? 0.95 : 0.15
      if (+i <= 5) v = !inside ? 0.1 : P.ori === 'frente' ? 0.99 : P.ori === 'lado' ? 0.9 : 0.2 + rnd() * 0.78
      pose[i] = [1 - x, yy, v] // câmera da frente: tela espelhada
    }
    return pose
  }
  // obedece ~0,5 s depois que a fala termina (passo imperfeito)
  const obey = clip => {
    if (['perf', 'n3', 'n2', 'n1', 'mexeu', 'foto', 'quase', 'ini', 'livre', 'fim'].includes(clip)) return // não são ordens de mexer ("perf" começa com "per"!)
    const k = 0.6 + rnd() * 0.8, step = clip.endsWith('p') ? 0.1 : clip.endsWith('2') ? 0.45 : 0.3, right = P.ori === 'frente' ? -1 : 1
    if (clip.startsWith('dir')) P.X += right * step * k
    if (clip.startsWith('esq')) P.X -= right * step * k
    if (clip.startsWith('fre')) P.X += P.dir * step * k
    if (clip.startsWith('tra')) P.X -= P.dir * step * k
    if (clip.startsWith('per')) P.Z -= step * 1.2 * k
    if (clip.startsWith('lon')) P.Z += step * 1.2 * k
    if (clip === 'incc') P.pitch = (P.pitch ?? 0) + 0.09 * k
    if (clip === 'incb') P.pitch = (P.pitch ?? 0) - 0.09 * k
    if (clip === 'vfre') P.ori = 'frente'
    if (clip === 'vlad') P.ori = 'lado'
    if (clip === 'vcos') P.ori = 'costas'
    if (clip === 'nvej') { P.X *= 0.3; P.Z = Math.max(P.Z, 1.3) }
    P.Z = Math.max(0.5, P.Z)
  }
  let seen = 0
  setInterval(() => {
    const s = window.__said ?? []
    while (seen < s.length) { const c = s[seen++]; (window.__saidT ??= []).push(c + "@" + Math.round(performance.now())); const d = (window.__dur?.[c] ?? 1.3) * 1000; setTimeout(() => obey(c), d + 500) }
  }, 50)
  // áudio que TOCOU de verdade (buffer decodificado), com hora e duração
  window.__played = []
  if (!location.protocol.startsWith('http')) return
  if (window.AudioBufferSourceNode) {
    const st = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...a) { if (this.buffer && this.buffer.duration > 0.2) window.__played.push({ t: performance.now(), d: this.buffer.duration * 1000, n: (window.__said ?? []).at(-1) }); return st.apply(this, a) }
  }
  fetch('./voz/dur.json').then(r => r.json()).then(j => { window.__dur = j })
}

const res = []
const ok = (n, c, i = '') => res.push(`${c ? 'OK  ' : 'FALHA'} ${n} ${i}`)
for (const bt of ['chromium', 'webkit']) {
  const b = bt === 'chromium'
    ? await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=user-gesture-required'] })
    : await webkit.launch()
  const ctx = await b.newContext({ viewport: { width: 369, height: 800 }, hasTouch: true, isMobile: bt === 'chromium', serviceWorkers: 'block', ...(bt === 'chromium' ? { permissions: ['camera'] } : {}) })
  await ctx.route(/supabase\.co/, r => r.fulfill({ status: 401, body: '{}' })) // nunca toca produção
  await ctx.addInitScript(world)
  const p = await ctx.newPage()
  const errs = []; p.on('pageerror', e => errs.push(e.message))
  await p.goto('http://localhost:5182/?demo'); await p.waitForSelector('.dock')
  await p.locator('.fab').tap() // único toque, igual no celular
  const t0 = Date.now()
  await p.waitForTimeout(9000); await p.screenshot({ path: `qa/guia-cam-${bt}.png` }) // tela no meio da guia
  // WebKit do Playwright não tem câmera falsa: lá dá pra ver a guia até o 3-2-1, não a foto em si
  if (bt === 'webkit') await p.waitForFunction(() => (window.__said ?? []).includes('n1'), null, { timeout: 90000 }).catch(() => {})
  else await p.waitForSelector('.hold-dock', { timeout: 150000 }).catch(() => {})
  const secs = ((Date.now() - t0) / 1000).toFixed(0)
  const said = await p.evaluate(() => window.__said ?? [])
  if (process.env.DBG) console.log(await p.evaluate(() => (window.__saidT ?? []).join(' ')))
  const played = await p.evaluate(() => window.__played)
  const tag = `[${bt}]`
  const formOk = await p.locator('.hold-dock').count() > 0
  const thumbs = await p.locator('.thumbs img').count()
  if (bt === 'webkit') { ok(`${tag} guia leva até "Perfeito", 3, 2, 1`, said.join(' ').includes('perf n3 n2 n1') && said[0] === 'ini', said.join(' ')) }
  else {
  ok(`${tag} as 4 fotos saíram sozinhas e chegou no peso`, formOk && thumbs === 4, `${thumbs} fotos em ${secs} s`)
  ok(`${tag} ordem: apresenta, guia, foto, de lado, de costas, pose livre, fim`, (() => {
    const i = c => said.indexOf(c)
    return i('ini') === 0 && i('perf') > 0 && i('vlad') > i('perf') && i('vcos') > i('vlad') && i('livre') > i('vcos') && i('fim') > i('livre') && said.filter(c => c === 'foto').length === 4
  })(), said.join(' '))
  ok(`${tag} cada aviso de virar sai 1 vez só`, said.filter(c => c === 'vlad').length === 1 && said.filter(c => c === 'vcos').length === 1)
  }
  if (bt === 'chromium') {
    ok(`${tag} toda fala tocou de verdade (áudio carregado)`, played.length === said.length, `${played.length} tocadas / ${said.length} faladas`)
    const over = played.slice(1).map((x, i) => [x.t - (played[i].t + played[i].d), played[i].n + '→' + x.n]).filter(([g]) => g < -40)
    ok(`${tag} nenhuma fala em cima da outra`, over.length === 0, over.map(([g, n]) => n + ' ' + g.toFixed(0) + ' ms').join(', '))
  }
  await p.screenshot({ path: `qa/guia-${bt}.png` })
  ok(`${tag} sem erro de JS`, errs.length === 0, errs.join(' | '))
  await b.close()
}
console.log(res.join('\n'))
process.exit(res.some(r => r.startsWith('FALHA')) ? 1 : 0)
