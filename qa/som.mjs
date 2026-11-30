// Bot do SOM: abre o check-in como no celular (toque no botão verde) e confere se o áudio liga e se a contagem
// 3-2-1 sai: com a voz ligada, as falas "três, dois, um" tocam de verdade; com a voz desligada, os bips.
import { chromium } from 'playwright'

async function run(voz) {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=user-gesture-required'] })
  const ctx = await b.newContext({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', permissions: ['camera'] })
  await ctx.route(/supabase\.co/, r => r.fulfill({ status: 401, body: '{}' }))
  await ctx.addInitScript(voz => {
    localStorage.setItem('frango.install.later', '9999999999999'); localStorage.setItem('frango.dicas3', '1'); localStorage.setItem('frango.voz', voz ? '1' : '0')
    window.__ctxs = []; window.__beeps = 0; window.__falas = 0
    const AC = window.AudioContext
    window.AudioContext = class extends AC { constructor(...a) { super(...a); window.__ctxs.push(this) } }
    const st = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (...a) { window.__beeps++; return st.apply(this, a) }
    const sb = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...a) { if (this.buffer?.duration > 0.2) window.__falas++; return sb.apply(this, a) }
  }, voz)
  const p = await ctx.newPage()
  const errs = []; p.on('pageerror', e => errs.push(e.message))
  await p.goto(process.env.FRANGO_URL ?? 'http://localhost:5182/?demo'); await p.waitForSelector('.dock')
  await p.locator('.fab').tap() // único toque: o que abre a câmera
  await p.waitForTimeout(3500) // carrega as falas + "Vamos lá!"
  const st1 = await p.evaluate(() => window.__ctxs.map(c => c.state))
  const before = await p.evaluate(() => [window.__beeps, window.__falas])
  await p.locator('.shoot').tap() // 3-2-1
  await p.waitForTimeout(3500)
  const after = await p.evaluate(() => [window.__beeps, window.__falas])
  await b.close()
  const beeps = after[0] - before[0], falas = after[1] - before[1]
  const ok = st1.includes('running') && (voz ? falas >= 3 : beeps >= 3) && !errs.length
  return { ok, voz, estados: st1, bips: beeps, falas, apresentou: before[1] >= 1, errs }
}
const a = await run(true), c = await run(false)
const ok = a.ok && a.apresentou && c.ok
console.log(ok ? 'SOM OK' : 'SOM FALHOU', JSON.stringify(a), JSON.stringify(c))
process.exit(ok ? 0 : 1)
