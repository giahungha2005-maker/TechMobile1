import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import axios from 'axios'
import { formatPrice } from '../../utils/formatPrice'
import { messageOf } from '../../services/operations'
import { createBankDemoPayment } from '../../utils/payments'
import { apiBaseUrl } from '../../services/apiBase'
import OtpStep from '../../components/OtpStep'

// Client riêng cho ngân hàng giả lập: không gửi token đăng nhập của cửa hàng,
// không dùng interceptor 401 của cửa hàng.
const bankApi = axios.create({ baseURL: apiBaseUrl })
const tokenKey = intentId => `sandboxBank:${intentId}`

const RESULT = {
  succeeded: { title: 'Thanh toán thành công', tone: 'success' },
  failed: { title: 'Thanh toán thất bại', tone: 'danger' },
  expired: { title: 'Giao dịch đã hết hạn', tone: 'warning' },
  cancelled: { title: 'Giao dịch đã hủy', tone: 'secondary' },
  refunded: { title: 'Giao dịch đã được hoàn tiền', tone: 'warning' }
}

function PaymentSandbox() {
  const { intentId } = useParams()
  const navigate = useNavigate()
  const [intent, setIntent] = useState(null)
  const [challenge, setChallenge] = useState(null)
  const [login, setLogin] = useState({ username: '', password: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const headers = () => ({ 'X-Sandbox-Bank-Token': sessionStorage.getItem(tokenKey(intentId)) || '' })

  const load = useCallback(async () => {
    try {
      const { data } = await bankApi.get(`/sandbox-bank/intents/${intentId}`, { headers: { 'X-Sandbox-Bank-Token': sessionStorage.getItem(tokenKey(intentId)) || '' } })
      setIntent(data)
    } catch (err) { setError(messageOf(err)) }
  }, [intentId])

  useEffect(() => { load() }, [load])

  const run = async (action) => {
    if (busy) return
    setBusy(true); setError('')
    try { await action() } catch (err) { setError(messageOf(err)); await load() } finally { setBusy(false) }
  }

  const handleLogin = (e) => {
    e.preventDefault()
    if (!login.username || !login.password) { setError('Nhập tên đăng nhập và mật khẩu ngân hàng demo'); return }
    run(async () => {
      const { data } = await bankApi.post(`/sandbox-bank/intents/${intentId}/login`, login)
      sessionStorage.setItem(tokenKey(intentId), data.bankToken)
      setLogin({ username: '', password: '' })
      setIntent(data.intent)
    })
  }

  const handleConfirm = () => run(async () => {
    const { data } = await bankApi.post(`/sandbox-bank/intents/${intentId}/confirm`, {}, { headers: headers() })
    setChallenge(data); setIntent(data.intent)
  })

  const verifyOtp = async (otp) => {
    try {
      const { data } = await bankApi.post(`/sandbox-bank/intents/${intentId}/verify`, { otp }, { headers: headers() })
      setIntent(data); setChallenge(null)
      sessionStorage.removeItem(tokenKey(intentId))
      window.dispatchEvent(new Event('inventoryUpdated'))
    } catch (err) {
      // Sai quá số lần: giao dịch chuyển failed, hiển thị màn hình kết quả.
      if (err.response?.status === 429) { setChallenge(null); await load() }
      throw err
    }
  }

  const resendOtp = async () => {
    const { data } = await bankApi.post(`/sandbox-bank/intents/${intentId}/resend`, {}, { headers: headers() })
    setChallenge(data)
  }

  const handleCancel = () => run(async () => {
    const { data } = await bankApi.post(`/sandbox-bank/intents/${intentId}/cancel`, {})
    sessionStorage.removeItem(tokenKey(intentId))
    setChallenge(null); setIntent(data)
  })

  const handleSwitchAccount = () => {
    sessionStorage.removeItem(tokenKey(intentId))
    setChallenge(null); setError('')
    setIntent(current => ({ ...current, account: null }))
  }

  const handleRetry = () => run(async () => { navigate(await createBankDemoPayment(intent.orderId)) })

  const finished = intent && RESULT[intent.status]
  const otpPending = intent?.status === 'otp_sent' && challenge && intent.account

  return (
    <main className="container my-4" data-testid="sandbox-bank-page">
      <div className="row justify-content-center">
        <div className="col-md-7 col-lg-6">
          <div className="alert alert-warning text-center mb-3" data-testid="sandbox-banner">
            <strong>TechBank Sandbox — NGÂN HÀNG GIẢ LẬP</strong><br />
            Môi trường demo phục vụ đồ án. Không nhập tài khoản, mật khẩu hay mã OTP của ngân hàng thật.
          </div>

          <div className="card shadow-sm">
            <div className="card-header bg-dark text-white d-flex justify-content-between align-items-center">
              <span className="fw-bold">TechBank Sandbox</span>
              <span className="badge bg-warning text-dark">DEMO</span>
            </div>
            <div className="card-body">
              {!intent && !error && <p className="text-center text-muted">Đang tải giao dịch...</p>}

              {intent && (
                <div className="border rounded p-3 mb-3 bg-light" data-testid="payment-summary">
                  <div className="d-flex justify-content-between"><span>Người nhận</span><strong>{intent.merchant}</strong></div>
                  <div className="d-flex justify-content-between"><span>Nội dung</span><strong data-testid="payment-description">{intent.description}</strong></div>
                  <div className="d-flex justify-content-between"><span>Số tiền</span><strong className="text-danger" data-testid="payment-amount">{formatPrice(intent.amount)}</strong></div>
                </div>
              )}

              {error && <div className="alert alert-danger py-2" role="alert" data-testid="bank-error">{error}</div>}

              {finished && (
                <div className="text-center" data-testid="pay-result" data-status={intent.status}>
                  <h4 className={`text-${finished.tone} mb-2`}>{finished.title}</h4>
                  {intent.transactionRef && <p className="mb-1">Mã giao dịch: <strong data-testid="transaction-ref">{intent.transactionRef}</strong></p>}
                  {intent.failureReason && <p className="text-muted">{intent.failureReason}</p>}
                  <div className="d-flex gap-2 justify-content-center mt-3">
                    {intent.status !== 'succeeded' && <button type="button" className="btn btn-primary" data-testid="pay-retry" onClick={handleRetry} disabled={busy}>Thanh toán lại</button>}
                    <Link to="/orders" className="btn btn-outline-secondary" data-testid="pay-back-orders">Xem đơn hàng</Link>
                  </div>
                </div>
              )}

              {intent && !finished && !intent.account && (
                <form onSubmit={handleLogin} data-testid="bank-login-form">
                  <h5 className="mb-3">Đăng nhập ngân hàng demo</h5>
                  <div className="mb-3">
                    <label className="form-label" htmlFor="bank-username">Tên đăng nhập</label>
                    <input id="bank-username" data-testid="bank-username" name="bankUsername" className="form-control" autoComplete="off" value={login.username} onChange={e => setLogin({ ...login, username: e.target.value })} />
                  </div>
                  <div className="mb-3">
                    <label className="form-label" htmlFor="bank-password">Mật khẩu</label>
                    <input id="bank-password" data-testid="bank-password" name="bankPassword" type="password" className="form-control" autoComplete="off" value={login.password} onChange={e => setLogin({ ...login, password: e.target.value })} />
                  </div>
                  <button type="submit" className="btn btn-dark w-100" data-testid="bank-login" disabled={busy}>Đăng nhập</button>
                  <p className="form-text mt-2 mb-0">Tài khoản thử nghiệm: <code>demo_bank</code> / <code>bank123</code></p>
                  <button type="button" className="btn btn-link px-0 mt-2" data-testid="bank-cancel" onClick={handleCancel} disabled={busy}>Hủy giao dịch</button>
                </form>
              )}

              {intent && !finished && intent.account && !otpPending && (
                <div data-testid="bank-confirm-step">
                  <h5 className="mb-3">Xác nhận thanh toán</h5>
                  <div className="d-flex justify-content-between"><span>Chủ tài khoản</span><strong>{intent.account.holderName}</strong></div>
                  <div className="d-flex justify-content-between"><span>Tài khoản nguồn</span><strong>{intent.account.accountNo}</strong></div>
                  <div className="d-flex justify-content-between mb-3"><span>Số dư khả dụng</span><strong data-testid="bank-balance">{formatPrice(intent.account.balance)}</strong></div>
                  <button type="button" className="btn btn-success w-100" data-testid="bank-confirm" onClick={handleConfirm} disabled={busy}>Xác nhận thanh toán</button>
                  <div className="d-flex justify-content-between mt-2">
                    <button type="button" className="btn btn-link px-0" data-testid="bank-switch-account" onClick={handleSwitchAccount} disabled={busy}>Đổi tài khoản</button>
                    <button type="button" className="btn btn-link px-0" data-testid="bank-cancel" onClick={handleCancel} disabled={busy}>Hủy giao dịch</button>
                  </div>
                </div>
              )}

              {otpPending && (
                <OtpStep
                  title="Nhập mã OTP giao dịch"
                  channelLabel="số điện thoại"
                  challenge={challenge}
                  submitLabel="Xác nhận giao dịch"
                  onVerify={verifyOtp}
                  onResend={resendOtp}
                  onBack={() => { setChallenge(null); setError('') }}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </main>
  )
}

export default PaymentSandbox
