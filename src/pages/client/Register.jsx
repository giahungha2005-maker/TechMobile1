import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api from '../../services/api'
import { messageOf } from '../../services/operations'
import OtpStep from '../../components/OtpStep'

function Register() {
  const navigate = useNavigate()

  const [formData, setFormData] = useState({
    fullName: '',
    username: '',
    email: '',
    password: '',
    confirmPassword: '',
    phone: '',
    address: ''
  })
  // Bước 2: phiên OTP do server cấp sau khi kiểm tra dữ liệu và gửi mã tới email.
  const [challenge, setChallenge] = useState(null)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const finishRegister = () => {
    alert('Đăng ký thành công')
    navigate('/login')
  }

  const handleChange = (e) => {
    const { name, value } = e.target

    // Cập nhật theo state trước đó: gõ nhanh (Selenium) không làm mất ký tự của ô khác.
    setFormData(current => ({
      ...current,
      [name]: value
    }))
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (submitting) return
    setError('')

    if (
      !formData.fullName ||
      !formData.username ||
      !formData.email ||
      !formData.password ||
      !formData.confirmPassword ||
      !formData.phone
    ) {
      setError('Vui lòng nhập đầy đủ thông tin bắt buộc')
      return
    }

    if (formData.password.length < 6) {
      setError('Mật khẩu phải có ít nhất 6 ký tự')
      return
    }

    if (formData.password !== formData.confirmPassword) {
      setError('Mật khẩu xác nhận không khớp')
      return
    }

    setSubmitting(true)
    try {
      // Server tự cấp ID, vai trò và trạng thái; client chỉ gửi thông tin nhập.
      const { confirmPassword, ...payload } = formData
      void confirmPassword
      const { data } = await api.post('/auth/register/start', payload)
      if (data.otpRequired) setChallenge(data)
      else finishRegister()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSubmitting(false)
    }
  }

  const verifyOtp = async (otp) => {
    await api.post('/auth/register/verify', { challengeId: challenge.challengeId, otp })
    finishRegister()
  }

  const resendOtp = async () => {
    const { data } = await api.post('/auth/otp/resend', { challengeId: challenge.challengeId, purpose: 'register' })
    setChallenge(data)
  }

  return (
    <div className="container mt-4">
      <div className="row justify-content-center">
        <div className="col-md-6">
          <div className="card shadow-sm">
            <div className="card-body">
              {challenge ? (
                <OtpStep
                  title="Xác thực email"
                  challenge={challenge}
                  submitLabel="Xác nhận đăng ký"
                  onVerify={verifyOtp}
                  onResend={resendOtp}
                  onBack={() => setChallenge(null)}
                />
              ) : (
              <>
              <h3 className="text-center mb-4">Đăng ký tài khoản</h3>

              <form onSubmit={handleSubmit}>
                <div className="mb-3">
                  <label className="form-label">Họ tên</label>
                  <input
                    type="text"
                    className="form-control"
                    name="fullName"
                    value={formData.fullName}
                    onChange={handleChange}
                  />
                </div>

                <div className="mb-3">
                  <label className="form-label">Tên đăng nhập</label>
                  <input
                    type="text"
                    className="form-control"
                    name="username"
                    value={formData.username}
                    onChange={handleChange}
                  />
                </div>

                <div className="mb-3">
                  <label className="form-label">Email</label>
                  <input
                    type="email"
                    className="form-control"
                    name="email"
                    value={formData.email}
                    onChange={handleChange}
                  />
                </div>

                <div className="mb-3">
                  <label className="form-label">Số điện thoại</label>
                  <input
                    type="text"
                    className="form-control"
                    name="phone"
                    value={formData.phone}
                    onChange={handleChange}
                  />
                </div>

                <div className="mb-3">
                  <label className="form-label">Địa chỉ</label>
                  <textarea
                    className="form-control"
                    name="address"
                    value={formData.address}
                    onChange={handleChange}
                  ></textarea>
                </div>

                <div className="mb-3">
                  <label className="form-label">Mật khẩu</label>
                  <input
                    type="password"
                    className="form-control"
                    name="password"
                    value={formData.password}
                    onChange={handleChange}
                  />
                </div>

                <div className="mb-3">
                  <label className="form-label">Xác nhận mật khẩu</label>
                  <input
                    type="password"
                    className="form-control"
                    name="confirmPassword"
                    value={formData.confirmPassword}
                    onChange={handleChange}
                  />
                </div>

                {error && <div className="alert alert-danger py-2" role="alert" data-testid="register-error">{error}</div>}

                <button type="submit" className="btn btn-primary w-100" disabled={submitting}>
                  Đăng ký
                </button>
              </form>

              <p className="text-center mt-3">
                Đã có tài khoản?{' '}
                <Link to="/login">Đăng nhập</Link>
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

export default Register
