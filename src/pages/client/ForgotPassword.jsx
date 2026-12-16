import { useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../services/api'
import { messageOf } from '../../services/operations'
import OtpStep from '../../components/OtpStep'

function ForgotPassword() {
  const [step, setStep] = useState('email')
  const [email, setEmail] = useState('')
  const [challenge, setChallenge] = useState(null)
  const [resetToken, setResetToken] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const requestCode = async (event) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const { data } = await api.post('/auth/password-reset/start', { email })
      setChallenge(data)
      setStep('otp')
    } catch (requestError) {
      setError(messageOf(requestError))
    } finally {
      setBusy(false)
    }
  }

  const verifyCode = async (otp) => {
    const { data } = await api.post('/auth/password-reset/verify', {
      challengeId: challenge.challengeId,
      otp
    })
    setResetToken(data.resetToken)
    setStep('password')
  }

  const resendCode = async () => {
    const { data } = await api.post('/auth/otp/resend', {
      challengeId: challenge.challengeId,
      purpose: 'password-reset'
    })
    setChallenge(data)
  }

  const savePassword = async (event) => {
    event.preventDefault()
    if (busy) return
    setError('')
    if (password.length < 6 || password.length > 128) {
      setError('Mật khẩu cần từ 6 đến 128 ký tự')
      return
    }
    if (password !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp')
      return
    }
    setBusy(true)
    try {
      await api.post('/auth/password-reset/complete', {
        resetToken,
        newPassword: password,
        confirmPassword
      })
      setResetToken('')
      setPassword('')
      setConfirmPassword('')
      setStep('complete')
    } catch (requestError) {
      setError(messageOf(requestError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="container mt-4">
      <div className="row justify-content-center">
        <div className="col-md-5">
          <div className="card shadow-sm">
            <div className="card-body">
              {step === 'email' && (
                <>
                  <h3 className="text-center mb-3">Quên mật khẩu</h3>
                  <p className="text-muted text-center">
                    Nhập email tài khoản. Nếu email đã đăng ký, chúng tôi sẽ gửi mã xác thực.
                  </p>
                  <form onSubmit={requestCode}>
                    <div className="mb-3">
                      <label className="form-label" htmlFor="reset-email">Email</label>
                      <input
                        id="reset-email"
                        data-testid="reset-email"
                        className="form-control"
                        type="email"
                        autoComplete="email"
                        required
                        value={email}
                        onChange={event => setEmail(event.target.value)}
                      />
                    </div>
                    {error && <div className="alert alert-danger py-2" role="alert" data-testid="reset-error">{error}</div>}
                    <button className="btn btn-primary w-100" type="submit" disabled={busy}>
                      {busy ? 'Đang gửi...' : 'Gửi mã xác thực'}
                    </button>
                  </form>
                  <p className="text-center mt-3 mb-0"><Link to="/login">Quay lại đăng nhập</Link></p>
                </>
              )}

              {step === 'otp' && challenge && (
                <>
                  <div className="alert alert-info py-2" role="status" data-testid="reset-generic-message">
                    {challenge.message}
                  </div>
                  <OtpStep
                    title="Xác thực đặt lại mật khẩu"
                    challenge={challenge}
                    recipientDescription="Nếu email đã đăng ký, mã đã được gửi tới địa chỉ bạn vừa nhập."
                    submitLabel="Xác nhận mã"
                    onVerify={verifyCode}
                    onResend={resendCode}
                    onBack={() => { setStep('email'); setError('') }}
                  />
                </>
              )}

              {step === 'password' && (
                <>
                  <h3 className="text-center mb-4">Đặt mật khẩu mới</h3>
                  <form onSubmit={savePassword}>
                    <div className="mb-3">
                      <label className="form-label" htmlFor="reset-new-password">Mật khẩu mới</label>
                      <input
                        id="reset-new-password"
                        data-testid="reset-new-password"
                        className="form-control"
                        type="password"
                        autoComplete="new-password"
                        minLength={6}
                        maxLength={128}
                        required
                        value={password}
                        onChange={event => setPassword(event.target.value)}
                      />
                    </div>
                    <div className="mb-3">
                      <label className="form-label" htmlFor="reset-confirm-password">Xác nhận mật khẩu</label>
                      <input
                        id="reset-confirm-password"
                        data-testid="reset-confirm-password"
                        className="form-control"
                        type="password"
                        autoComplete="new-password"
                        minLength={6}
                        maxLength={128}
                        required
                        value={confirmPassword}
                        onChange={event => setConfirmPassword(event.target.value)}
                      />
                    </div>
                    {error && <div className="alert alert-danger py-2" role="alert" data-testid="reset-error">{error}</div>}
                    <button className="btn btn-primary w-100" type="submit" disabled={busy}>
                      {busy ? 'Đang lưu...' : 'Đặt lại mật khẩu'}
                    </button>
                  </form>
                </>
              )}

              {step === 'complete' && (
                <>
                  <div className="alert alert-success" role="status" data-testid="reset-success">
                    Mật khẩu đã được đặt lại. Hãy đăng nhập bằng mật khẩu mới.
                  </div>
                  <Link className="btn btn-primary w-100" to="/login">Đăng nhập</Link>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default ForgotPassword
