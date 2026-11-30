// iPhone mudo (30/nov, Gabriel): no Safari o Web Audio obedece a chave de silencioso. O app liga
// navigator.audioSession.type = 'playback' (iOS 17+) enquanto a câmera está aberta. Este bot (WebKit = motor do Safari)
// confere a ORDEM: modo ligado já no toque do botão da câmera, antes de qualquer fala; volta pra 'auto' ao fechar.
// A chave física não dá pra simular: o audioSession é um "espião" que registra as trocas.
import { webkit } from 'playwright'
const b = await webkit.launch()
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' })
await ctx.route(/supabase\.co/, r => r.fulfill({ status: 401, body: '{}' }))
await ctx.addInitScript(() => {
  try { localStorage.setItem('frango.install.later', '9999999999999'); localStorage.setItem('frango.dicas3', '1') } catch { /* */ }
  window.__log = []
  let t = 'auto'
  Object.defineProperty(navigator, 'audioSession', { value: { get type() { return t }, set type(v) { t = v; window.__log.push('tipo=' + v) } }, configurable: true })
  // marca quando a 1ª fala/bip tenta tocar
  for (const C of [window.AudioBufferSourceNode, window.OscillatorNode].filter(Boolean)) {
    const st = C.prototype.start
    C.prototype.start = function (...a) { if (!(this.buffer && this.buffer.length <= 1)) window.__log.push('som'); return st.apply(this, a) }
  }
})
const p = await ctx.newPage()
const errs = []; p.on('pageerror', e => errs.push(e.message))
await p.goto('http://localhost:5182/?demo'); await p.waitForSelector('.dock')
const antes = await p.evaluate(() => navigator.audioSession.type)
await p.locator('.fab').tap()
await p.waitForTimeout(3000)
const aberto = await p.evaluate(() => navigator.audioSession.type)
await p.getByRole('button', { name: 'Fechar' }).first().tap()
await p.waitForTimeout(800)
const fechado = await p.evaluate(() => navigator.audioSession.type)
const log = await p.evaluate(() => window.__log)
await b.close()
const res = []
const ok = (n, c, i = '') => res.push(`${c ? 'OK  ' : 'FALHA'} ${n} ${i}`)
ok('fora da câmera o app não mexe no som do iPhone (música do usuário segue)', antes === 'auto')
ok('câmera aberta: toca mesmo no silencioso (playback)', aberto === 'playback')
const i1 = log.indexOf('tipo=playback'), i2 = log.indexOf('som')
ok('modo ligado ANTES do 1º som', i1 >= 0 && (i2 < 0 || i1 < i2), log.join(' '))
ok('fechou a câmera: volta pro normal', fechado === 'auto')
ok('sem erro de JS', !errs.length, errs.join(' | '))
console.log(res.join('\n'))
process.exit(res.some(r => r.startsWith('FALHA')) ? 1 : 0)
