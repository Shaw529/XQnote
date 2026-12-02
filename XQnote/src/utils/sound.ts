/** 到点提醒音：Web Audio 生成双音“叮咚”，无需外部音频资源 */
let ctx: AudioContext | null = null

export function playReminderSound(): void {
  try {
    ctx ??= new AudioContext()
    if (ctx.state === 'suspended') void ctx.resume()
    const now = ctx.currentTime
    beep(ctx, 880, now, 0.18)
    beep(ctx, 660, now + 0.2, 0.26)
  } catch {
    // 音频不可用时静默降级（系统通知仍会弹出）
  }
}

function beep(ctx: AudioContext, freq: number, at: number, duration: number): void {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'sine'
  osc.frequency.value = freq
  gain.gain.setValueAtTime(0.0001, at)
  gain.gain.exponentialRampToValueAtTime(0.18, at + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + duration)
  osc.connect(gain).connect(ctx.destination)
  osc.start(at)
  osc.stop(at + duration + 0.02)
}
