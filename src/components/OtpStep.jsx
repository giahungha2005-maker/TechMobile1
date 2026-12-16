import { useEffect, useState } from 'react'
import { messageOf } from '../services/operations'

// Bước nhập mã OTP dùng chung cho đăng ký, đăng nhập và thanh toán ngân hàng demo.
// Một ô nhập duy nhất (ổn định cho Selenium), lỗi hiển thị ngay trong trang, không dùng alert.
function OtpStep({ challenge, title = 'Xác thực OTP', channelLabel = 'email', recipientDescription, submitLabel = 'Xác nhận', onVerify, onResend, onBack }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [busy, setBusy] = useState(false)
  const [countdown, setCountdown] = useState(() => ({
    challenge,
    resendLeft: challenge?.resendAfter || 0,
    expiresLeft: challenge?.expiresIn || 0
  }))

  if (countdown.challenge !== challenge) {
    setCountdown({
      challenge,
      resendLeft: challenge?.resendAfter || 0,
      expiresLeft: challenge?.expiresIn || 0
    })
  }

  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown(value => ({
        ...value,
        resendLeft: Math.max(0, value.resendLeft - 1),
        expiresLeft: Math.max(0, value.expiresLeft - 1)
      }))
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  const { resendLeft, expiresLeft } = countdown
  const handleSubmit = async (e) => {
    e.preventDefault()
    if (busy) return
    if (!/^\d{6}$/.test(code.trim())) { setError('Mã OTP gồm 6 chữ số'); return }
    setBusy(true); setError(''); setInfo('')
    try { await onVerify(code.trim()) } catch (err) { setError(messageOf(err)); setCode('') } finally { setBusy(false) }
  }

  const handleResend = async () => {
    if (busy || resendLeft > 0) return
    setBusy(true); setError(''); setInfo('')
    try {
      await onResend()
      setCode('')
      setInfo('Đã gửi mã mới. Mã cũ không còn hiệu lực.')
    } catch (err) { setError(messageOf(err)) } finally { setBusy(false) }
  }

  const minutes = Math.floor(expiresLeft / 60), seconds = String(expiresLeft % 60).padStart(2, '0')

  return (
    <form onSubmit={handleSubmit} data-testid="otp-step" data-challenge-id={challenge?.challengeId} noValidate>
      <h3 className="text-center mb-3">{title}</h3>
      <p className="text-center text-muted mb-3">
        {recipientDescription || <>Mã gồm 6 chữ số đã được gửi tới {channelLabel}{' '}
          <strong data-testid="otp-masked-to">{challenge?.maskedTo}</strong></>}
      </p>

      <div className="mb-3">
        <label className="form-label" htmlFor="otp-input">Mã OTP</label>
        <input
          id="otp-input"
          data-testid="otp-input"
          name="otp"
          className="form-control form-control-lg text-center"
          style={{ letterSpacing: '0.5em' }}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder="••••••"
          autoFocus
        />
        <div className="form-text">
          {expiresLeft > 0 ? `Mã hết hạn sau ${minutes}:${seconds}` : 'Mã đã hết hạn, vui lòng gửi lại mã.'}
        </div>
      </div>

      {error && <div className="alert alert-danger py-2" role="alert" data-testid="otp-error">{error}</div>}
      {info && <div className="alert alert-success py-2" role="status" data-testid="otp-info">{info}</div>}

      <button type="submit" className="btn btn-primary w-100" data-testid="otp-submit" disabled={busy}>
        {busy ? 'Đang xử lý...' : submitLabel}
      </button>

      <div className="d-flex justify-content-between mt-3">
        {onBack ? <button type="button" className="btn btn-link p-0" data-testid="otp-back" onClick={onBack} disabled={busy}>Quay lại</button> : <span />}
        <button type="button" className="btn btn-link p-0" data-testid="otp-resend" onClick={handleResend} disabled={busy || resendLeft > 0}>
          {resendLeft > 0 ? `Gửi lại mã (${resendLeft}s)` : 'Gửi lại mã'}
        </button>
      </div>
    </form>
  )
}

export default OtpStep
