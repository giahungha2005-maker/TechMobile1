import { useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../services/api'
import { saveCurrentUser } from '../../utils/auth'
import { messageOf } from '../../services/operations'
import OtpStep from '../../components/OtpStep'

// Đăng nhập hai bước: mật khẩu → OTP gửi qua email (khi server bật OTP_LOGIN).
// Server không bật OTP thì trả token ngay, luồng giữ như cũ.
function Login() {
  const [formData, setFormData] = useState({
    account: '',
    password: ''
  })
  const [challenge, setChallenge] = useState(null)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleChange = (e) => {
    const { name, value } = e.target

    // Cập nhật theo state trước đó: gõ nhanh (Selenium) không làm mất ký tự của ô khác.
    setFormData(current => ({
      ...current,
      [name]: value
    }))
  }

  const finishLogin = ({ user, token }) => {
    if (!user || !token) {
      setError('Không nhận được phiên đăng nhập. Vui lòng thử lại.')
      return
    }

    localStorage.setItem('authToken', token)
    saveCurrentUser({
      id: user.id,
      fullName: user.fullName,
      username: user.username,
      email: user.email,
      phone: user.phone,
      address: user.address,
      role: user.role,
      status: user.status
    })

    alert('Đăng nhập thành công')

    if (user.role === 'admin' || user.role === 'staff') {
      window.location.href = '/admin'
    } else {
      window.location.href = '/'
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (submitting) return

    if (!formData.account || !formData.password) {
      setError('Vui lòng nhập đầy đủ thông tin')
      return
    }

    setSubmitting(true)
    setError('')
    try {
      const { data } = await api.post('/auth/login', formData, { withCredentials: true })
      if (data.otpRequired) {
        setChallenge(data)
        setFormData(current => ({ ...current, password: '' }))
        return
      }
      finishLogin(data)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSubmitting(false)
    }
  }

  const verifyOtp = async (otp) => {
    const { data } = await api.post('/auth/login/verify', { challengeId: challenge.challengeId, otp }, { withCredentials: true })
    finishLogin(data)
  }

  const resendOtp = async () => {
    const { data } = await api.post('/auth/otp/resend', { challengeId: challenge.challengeId, purpose: 'login' })
    setChallenge(data)
  }

  return (
    <div className="container mt-4">
      <div className="row justify-content-center">
        <p></p>
        <div className="col-md-5">
          <div className="card shadow-sm">
            <div className="card-body">
              {challenge ? (
                <OtpStep
                  title="Xác thực đăng nhập"
                  challenge={challenge}
                  submitLabel="Xác nhận đăng nhập"
                  onVerify={verifyOtp}
                  onResend={resendOtp}
                  onBack={() => { setChallenge(null); setError('') }}
                />
              ) : (
                <>
                  <h3 className="text-center mb-4">Đăng nhập</h3>

                  <form onSubmit={handleSubmit}>
                    <div className="mb-3">
                      <label className="form-label">Email hoặc tên đăng nhập</label>
                      <input
                        type="text"
                        className="form-control"
                        name="account"
                        value={formData.account}
                        onChange={handleChange}
                        placeholder="Nhập email hoặc username"
                        autoComplete="username"
                      />
                    </div>

                    <div className="mb-3">
                      <label className="form-label">Mật khẩu</label>
                      <input
                        type="password"
                        className="form-control"
                        name="password"
                        value={formData.password}
                        onChange={handleChange}
                        placeholder="Nhập mật khẩu"
                        autoComplete="current-password"
                      />
                    </div>

                    <div className="text-end mb-3">
                      <Link to="/forgot-password">Quên mật khẩu?</Link>
                    </div>

                    {error && <div className="alert alert-danger py-2" role="alert" data-testid="login-error">{error}</div>}

                    <button type="submit" className="btn btn-primary w-100" disabled={submitting}>
                      Đăng nhập
                    </button>
                  </form>

                  <p className="text-center mt-4">
                    Chưa có tài khoản?{' '}
                    <Link to="/register">Đăng ký ngay</Link>
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default Login
